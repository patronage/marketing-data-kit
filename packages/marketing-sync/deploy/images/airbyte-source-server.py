"""Bounded streaming HTTP wrapper for Airbyte connector containers.

Control requests are small JSON documents. Artifact bytes move through session
endpoints and bounded files on ephemeral container disk, never through an
in-memory JSON response. The Worker owns durable custody and deletes sessions.
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import os
import re
import signal
import shlex
import shutil
import socket
import subprocess
import tempfile
import threading

CONNECTOR_COMMAND = shlex.split(os.environ["AIRBYTE_CONNECTOR_COMMAND"])
CONNECTOR_IMAGE = os.environ["AIRBYTE_CONNECTOR_IMAGE"]
CONNECTOR_SERVICE = os.environ["AIRBYTE_CONNECTOR_SERVICE"]
READ_TIMEOUT_SECONDS = int(os.environ.get("AIRBYTE_READ_TIMEOUT_SECONDS", "1860"))
WRITE_TIMEOUT_SECONDS = int(os.environ.get("AIRBYTE_WRITE_TIMEOUT_SECONDS", "1260"))
MAX_ARTIFACT_BYTES = int(os.environ.get("AIRBYTE_MAX_ARTIFACT_BYTES", str(2 * 1024**3)))
MAX_DIAGNOSTIC_BYTES = int(os.environ.get("AIRBYTE_MAX_DIAGNOSTIC_BYTES", str(8 * 1024**2)))
MAX_DESTINATION_INPUT_BYTES = int(os.environ.get("AIRBYTE_MAX_DESTINATION_INPUT_BYTES", str(2 * 1024**3)))
IMAGE_BUILD_OPTIONS = os.environ.get("AIRBYTE_IMAGE_BUILD_OPTIONS", "")
JAVA_TRUST_STORE = os.environ.get("AIRBYTE_JAVA_TRUST_STORE", "")
NETWORK_CHECK_PORTS = {
    int(port)
    for port in os.environ.get("AIRBYTE_NETWORK_CHECK_PORTS", "5432").split(",")
    if port.strip()
}
NETWORK_CHECK_TIMEOUT_SECONDS = 10
MIN_INNER_TIMEOUT_SECONDS = 30
# An interrupted run keeps its unexpired two-hour stream lease so an orphaned
# write can end before the next run takes the key. The lease is refreshed every
# 30 minutes, so a write that starts just before a missed refresh must still end
# inside the lease. One hour leaves that margin.
MAX_WRITE_TIMEOUT_SECONDS = 3600
WRAPPER_VERSION = "ads-sync-wrapper-v0.6"
SESSION_ID = re.compile(r"^[A-Za-z0-9_-]{1,160}$")
SESSION_ROUTE = re.compile(r"^/sessions/(?P<session>[A-Za-z0-9_-]{1,160})(?:/(?P<stream>stdout|stderr))?$")
WRITE_ROUTE = re.compile(r"^/write-sessions/(?P<session>[A-Za-z0-9_-]{1,160})/messages$")
SESSIONS = {}
SESSIONS_LOCK = threading.Lock()


def timed_command(seconds, args):
    timeout = shutil.which("timeout")
    return [timeout, str(seconds), *args] if timeout else args


class ArtifactTooLarge(Exception):
    pass


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path in ("/", "/health", "/metadata"):
            self.respond_json({
                "buildOptions": IMAGE_BUILD_OPTIONS,
                "connectorImage": CONNECTOR_IMAGE,
                "service": CONNECTOR_SERVICE,
                "status": "ok",
                "wrapperVersion": WRAPPER_VERSION,
            })
            return
        if self.path == "/spec":
            self.run_airbyte_json(["spec"], 60)
            return
        match = SESSION_ROUTE.fullmatch(self.path)
        if match and match.group("stream"):
            self.stream_session_file(match.group("session"), match.group("stream"))
            return
        self.respond_json({"error": "Not found"}, 404)

    def do_POST(self):
        if self.path in ("/check", "/discover"):
            self.run_config_command(self.path[1:])
            return
        if self.path == "/read-sessions":
            self.run_read_session()
            return
        if self.path == "/write-sessions":
            self.create_write_session()
            return
        match = WRITE_ROUTE.fullmatch(self.path)
        if match:
            self.run_write_session(match.group("session"))
            return
        if self.path == "/network-check":
            self.run_network_check()
            return
        self.respond_json({"error": "Not found"}, 404)

    def do_DELETE(self):
        match = SESSION_ROUTE.fullmatch(self.path)
        if not match or match.group("stream"):
            self.respond_json({"error": "Not found"}, 404)
            return
        session_id = match.group("session")
        if self.get_session(session_id) is None:
            self.respond_json({"error": "Session not found"}, 404)
            return
        self.remove_session(session_id)
        self.send_response(204)
        self.end_headers()

    def log_message(self, _format, *_args):
        return

    def run_config_command(self, command):
        payload = self.read_json_object()
        if payload is None:
            return
        config_path = self.write_json(payload)
        try:
            self.run_airbyte_json([command, "--config", config_path], 210)
        finally:
            self.unlink_all([config_path])

    def run_read_session(self):
        payload = self.read_session_payload()
        if payload is None:
            return
        session_id, config, catalog = payload
        session = self.reserve_session(session_id, "read")
        if session is None:
            return
        paths = []
        try:
            paths.append(self.write_json(config))
            paths.append(self.write_json(catalog))
            args = ["read", "--config", paths[0], "--catalog", paths[1]]
            state = self.last_payload.get("state")
            if state is not None:
                paths.append(self.write_json(state))
                args.extend(["--state", paths[2]])
            self.run_airbyte_session(session_id, session, args, READ_TIMEOUT_SECONDS)
        except BaseException:
            self.remove_session(session_id)
            raise
        finally:
            self.unlink_all(paths)

    def create_write_session(self):
        payload = self.read_session_payload()
        if payload is None:
            return
        session_id, config, catalog = payload
        session = self.reserve_session(session_id, "write")
        if session is None:
            return
        paths = []
        try:
            paths.append(self.write_json(config))
            paths.append(self.write_json(catalog))
            session["config"] = paths[0]
            session["catalog"] = paths[1]
            self.respond_json({"sessionId": session_id}, 201)
        except BaseException:
            self.unlink_all(paths)
            self.remove_session(session_id)
            raise

    def run_write_session(self, session_id):
        session = self.get_session(session_id)
        if session is None or session.get("kind") != "write":
            self.respond_json({"error": "Write session not found"}, 404)
            return
        input_path = os.path.join(session["directory"], "input.ndjson")
        try:
            input_result = self.spool_request_body(input_path)
            args = ["write", "--config", session["config"], "--catalog", session["catalog"]]
            self.run_airbyte_session(
                session_id,
                session,
                args,
                WRITE_TIMEOUT_SECONDS,
                inner_margin_seconds=60,
                maximum_timeout_seconds=MAX_WRITE_TIMEOUT_SECONDS,
                stdin_path=input_path,
                input_result=input_result,
            )
        except ArtifactTooLarge as error:
            self.respond_json({"error": str(error), "sessionId": session_id}, 413)
        finally:
            self.unlink_all([session.get("config"), session.get("catalog")])
            session.pop("config", None)
            session.pop("catalog", None)

    def run_airbyte_session(self, session_id, session, args, timeout_seconds,
                            inner_margin_seconds=30, stdin_path=None, input_result=None,
                            maximum_timeout_seconds=None):
        redacted_args = ["<config>" if str(arg).endswith(".json") else arg for arg in args]
        if maximum_timeout_seconds is not None and timeout_seconds > maximum_timeout_seconds:
            self.respond_json({
                "args": redacted_args,
                "error": "Connector write budget exceeds the stream lease",
                "maximumTimeoutSeconds": maximum_timeout_seconds,
                "timeoutSeconds": timeout_seconds,
            }, 500)
            return
        inner_timeout_seconds = timeout_seconds - inner_margin_seconds
        if inner_timeout_seconds < MIN_INNER_TIMEOUT_SECONDS:
            self.respond_json({
                "args": redacted_args,
                "error": "Connector timeout budget is too small",
                "minimumTimeoutSeconds": inner_margin_seconds + MIN_INNER_TIMEOUT_SECONDS,
                "timeoutSeconds": timeout_seconds,
            }, 500)
            return
        stdout_path = os.path.join(session["directory"], "stdout")
        stderr_path = os.path.join(session["directory"], "stderr")
        stdin_handle = open(stdin_path, "rb") if stdin_path else subprocess.DEVNULL
        errors = []
        try:
            process = subprocess.Popen(
                [*CONNECTOR_COMMAND, *args],
                stdin=stdin_handle, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                start_new_session=True,
            )
            results = {}

            def drain(name, source, target, limit):
                try:
                    results[name] = self.spool_stream(source, target, limit)
                except BaseException as error:
                    errors.append(error)
                    self.kill_process_group(process)

            stdout_thread = threading.Thread(target=drain, args=("stdout", process.stdout, stdout_path, MAX_ARTIFACT_BYTES), daemon=True)
            stderr_thread = threading.Thread(target=drain, args=("stderr", process.stderr, stderr_path, MAX_DIAGNOSTIC_BYTES), daemon=True)
            stdout_thread.start()
            stderr_thread.start()
            try:
                exit_code = process.wait(timeout=inner_timeout_seconds)
            except subprocess.TimeoutExpired:
                self.kill_process_group(process)
                process.wait()
                self.respond_json({"args": redacted_args, "error": "Connector timed out"}, 504)
                return
            stdout_thread.join()
            stderr_thread.join()
            if errors:
                raise errors[0]
            session.update(results)
            body = {
                "args": redacted_args,
                "exitCode": exit_code,
                "sessionId": session_id,
                "stderrLength": results["stderr"]["length"],
                "stderrSha256": results["stderr"]["sha256"],
                "stdoutLength": results["stdout"]["length"],
                "stdoutSha256": results["stdout"]["sha256"],
                "success": exit_code == 0,
            }
            if input_result:
                body["inputLength"] = input_result["length"]
                body["inputSha256"] = input_result["sha256"]
            self.respond_json(body, 200 if exit_code == 0 else 502)
        except ArtifactTooLarge as error:
            self.respond_json({"error": str(error), "sessionId": session_id}, 413)
        finally:
            if stdin_path:
                stdin_handle.close()

    @staticmethod
    def kill_process_group(process):
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    @staticmethod
    def spool_stream(source, target, limit):
        digest = hashlib.sha256()
        length = 0
        with open(target, "wb") as destination:
            while True:
                chunk = source.read(64 * 1024)
                if not chunk:
                    break
                length += len(chunk)
                if length > limit:
                    raise ArtifactTooLarge(f"Artifact exceeds configured {limit}-byte limit")
                digest.update(chunk)
                destination.write(chunk)
        return {"length": length, "sha256": digest.hexdigest()}

    def spool_request_body(self, target):
        # Cloudflare may remove Content-Length from a streamed container fetch.
        # The Worker supplies the same measured length through this retained
        # internal header so the wrapper can keep a bounded exact-byte read.
        length_header = (
            self.headers.get("x-airbyte-content-length")
            or self.headers.get("content-length")
        )
        if length_header is None:
            raise ArtifactTooLarge("Destination input requires an exact length header")
        try:
            length = int(length_header)
        except ValueError as error:
            raise ArtifactTooLarge("Destination input has an invalid exact length") from error
        if length < 0:
            raise ArtifactTooLarge("Destination input has an invalid exact length")
        if length > MAX_DESTINATION_INPUT_BYTES:
            raise ArtifactTooLarge(f"Destination input exceeds configured {MAX_DESTINATION_INPUT_BYTES}-byte limit")
        transfer_encodings = [
            value.strip().lower()
            for value in self.headers.get("transfer-encoding", "").split(",")
            if value.strip()
        ]
        if transfer_encodings:
            if transfer_encodings != ["chunked"]:
                raise ArtifactTooLarge("Destination input uses an unsupported transfer encoding")
            return self.spool_chunked_request_body(target, length)
        digest = hashlib.sha256()
        remaining = length
        with open(target, "wb") as destination:
            while remaining:
                chunk = self.rfile.read(min(64 * 1024, remaining))
                if not chunk:
                    raise ConnectionError("Destination input ended before Content-Length")
                remaining -= len(chunk)
                digest.update(chunk)
                destination.write(chunk)
        return {"length": length, "sha256": digest.hexdigest()}

    def spool_chunked_request_body(self, target, expected_length):
        digest = hashlib.sha256()
        decoded_length = 0
        with open(target, "wb") as destination:
            while True:
                size_line = self.rfile.readline(129)
                if not size_line.endswith(b"\r\n") or len(size_line) > 128:
                    raise ArtifactTooLarge("Destination input has an invalid chunk header")
                size_token = size_line[:-2].split(b";", 1)[0]
                if not re.fullmatch(rb"[0-9A-Fa-f]+", size_token):
                    raise ArtifactTooLarge("Destination input has an invalid chunk size")
                try:
                    chunk_length = int(size_token, 16)
                except ValueError as error:
                    raise ArtifactTooLarge("Destination input has an invalid chunk size") from error
                if chunk_length == 0:
                    self.consume_chunked_trailers()
                    break
                if decoded_length + chunk_length > expected_length:
                    raise ArtifactTooLarge("Destination input exceeds its declared exact length")
                remaining = chunk_length
                while remaining:
                    chunk = self.rfile.read(min(64 * 1024, remaining))
                    if not chunk:
                        raise ArtifactTooLarge("Destination input ended inside a chunk")
                    remaining -= len(chunk)
                    decoded_length += len(chunk)
                    digest.update(chunk)
                    destination.write(chunk)
                if self.rfile.read(2) != b"\r\n":
                    raise ArtifactTooLarge("Destination input chunk is missing its terminator")
        if decoded_length != expected_length:
            raise ArtifactTooLarge("Destination input did not match its declared exact length")
        return {"length": decoded_length, "sha256": digest.hexdigest()}

    def consume_chunked_trailers(self):
        trailer_bytes = 0
        while True:
            line = self.rfile.readline(1025)
            trailer_bytes += len(line)
            if not line.endswith(b"\r\n") or trailer_bytes > 8 * 1024:
                raise ArtifactTooLarge("Destination input has invalid chunk trailers")
            if line == b"\r\n":
                return

    def stream_session_file(self, session_id, stream):
        session = self.get_session(session_id)
        path = os.path.join(session["directory"], stream) if session else None
        if not path or not os.path.isfile(path):
            self.respond_json({"error": "Session artifact not found"}, 404)
            return
        length = os.path.getsize(path)
        self.send_response(200)
        self.send_header("content-type", "application/x-ndjson" if stream == "stdout" else "text/plain; charset=utf-8")
        self.send_header("content-length", str(length))
        self.end_headers()
        with open(path, "rb") as artifact:
            while True:
                chunk = artifact.read(64 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def read_session_payload(self):
        payload = self.read_json_object()
        if payload is None:
            return None
        self.last_payload = payload
        config = payload.get("config")
        catalog = payload.get("catalog")
        session_id = payload.get("sessionId")
        if not isinstance(config, dict) or not isinstance(catalog, dict):
            self.respond_json({"error": "Request body must include config and catalog objects"}, 400)
            return None
        if not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id):
            self.respond_json({"error": "sessionId must use 1-160 letters, digits, underscores, or hyphens"}, 400)
            return None
        return session_id, config, catalog

    def reserve_session(self, session_id, kind):
        directory = tempfile.mkdtemp(prefix="ads-sync-session-")
        session = {"directory": directory, "kind": kind}
        with SESSIONS_LOCK:
            if session_id in SESSIONS:
                shutil.rmtree(directory, ignore_errors=True)
                self.respond_json({"error": "Session already exists"}, 409)
                return None
            SESSIONS[session_id] = session
        return session

    @staticmethod
    def get_session(session_id):
        with SESSIONS_LOCK:
            return SESSIONS.get(session_id)

    @staticmethod
    def pop_session(session_id):
        with SESSIONS_LOCK:
            return SESSIONS.pop(session_id, None)

    def remove_session(self, session_id):
        session = self.pop_session(session_id)
        if session:
            self.unlink_all([session.get("config"), session.get("catalog")])
            shutil.rmtree(session["directory"], ignore_errors=True)

    def run_airbyte_json(self, args, timeout_seconds):
        redacted_args = ["<config>" if arg.endswith(".json") else arg for arg in args]
        try:
            result = subprocess.run(
                timed_command(timeout_seconds - 30, [*CONNECTOR_COMMAND, *args]),
                capture_output=True, check=False, timeout=timeout_seconds,
            )
        except subprocess.TimeoutExpired:
            self.respond_json({"args": redacted_args, "error": "Connector timed out"}, 504)
            return
        try:
            stdout = result.stdout.decode("utf-8")
            stderr = result.stderr.decode("utf-8")
        except UnicodeDecodeError:
            self.respond_json({"args": redacted_args, "error": "Connector output was not UTF-8"}, 502)
            return
        body = {
            "args": redacted_args, "exitCode": result.returncode,
            "stderr": stderr, "stderrLength": len(result.stderr),
            "stdout": stdout, "stdoutLength": len(result.stdout),
            "success": result.returncode == 0,
        }
        self.respond_json(body, 200 if result.returncode == 0 else 502)

    def run_network_check(self):
        payload = self.read_json_object()
        if payload is None:
            return
        host = payload.get("host")
        port = payload.get("port")
        if not isinstance(host, str) or not host or any(c.isspace() for c in host):
            self.respond_json({"error": "host must be a non-empty hostname"}, 400)
            return
        if not isinstance(port, int) or port not in NETWORK_CHECK_PORTS:
            self.respond_json({"error": "port is not in the AIRBYTE_NETWORK_CHECK_PORTS allowlist"}, 400)
            return
        try:
            with socket.create_connection((host, port), timeout=NETWORK_CHECK_TIMEOUT_SECONDS):
                pass
        except Exception as error:
            self.respond_json({"connected": False, "errorType": type(error).__name__}, 502)
            return
        self.respond_json({"connected": True, "trustStore": self.trust_store_status()})

    def trust_store_status(self):
        if not JAVA_TRUST_STORE:
            return None
        readable = os.path.isfile(JAVA_TRUST_STORE) and os.access(JAVA_TRUST_STORE, os.R_OK)
        keytool_readable = False
        if readable:
            try:
                keytool = subprocess.run(
                    ["keytool", "-list", "-keystore", JAVA_TRUST_STORE, "-storepass", "changeit"],
                    capture_output=True, check=False, timeout=NETWORK_CHECK_TIMEOUT_SECONDS,
                )
                keytool_readable = keytool.returncode == 0
            except Exception:
                keytool_readable = False
        return {
            "destinationOptionsPresent": "javax.net.ssl.trustStore=" in os.environ.get("DESTINATION_POSTGRES_OPTS", ""),
            "keytoolReadable": keytool_readable, "path": JAVA_TRUST_STORE, "readable": readable,
        }

    def read_json_object(self):
        length = int(self.headers.get("content-length", "0"))
        if length <= 0:
            self.respond_json({"error": "Request body is required"}, 400)
            return None
        try:
            value = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self.respond_json({"error": "Request body must be JSON"}, 400)
            return None
        if not isinstance(value, dict):
            self.respond_json({"error": "Request body must be a JSON object"}, 400)
            return None
        return value

    def write_json(self, value):
        handle = tempfile.NamedTemporaryFile(delete=False, mode="w", suffix=".json")
        try:
            with handle:
                json.dump(value, handle)
        except BaseException:
            self.unlink_all([handle.name])
            raise
        return handle.name

    @staticmethod
    def unlink_all(paths):
        for path in paths:
            if not path:
                continue
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass

    def respond_json(self, body, status=200):
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("AIRBYTE_WRAPPER_PORT", "8080"))), Handler).serve_forever()
