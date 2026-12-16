import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import {
  providerManifests,
  supportedImageVersions,
} from "@patronage/marketing-sync";
import { afterAll, describe, expect, it } from "vitest";

import {
  buildInputs,
  deploymentFileAccess,
  wranglerBuildProblems,
} from "../scripts/generate-deployment-files.js";

const imagesDir = import.meta.dirname;
const readImageFile = (name: string) =>
  readFileSync(path.join(imagesDir, name), "utf-8");

/** Each container kind's reference Dockerfile, from the manifests. */
const dockerfiles: Readonly<Record<string, string>> = {
  destination: "Dockerfile.postgres",
  ...Object.fromEntries(
    providerManifests.map(({ id, runner }) => [id, runner.dockerfile])
  ),
};

/** Every Dockerfile in the shared build context. */
const contextDockerfiles = readdirSync(imagesDir).filter(
  (name) => name.startsWith("Dockerfile") && !name.endsWith(".dockerignore")
);

/**
 * The allowlist one Dockerfile's build reads: its own
 * `<Dockerfile>.dockerignore` when it has one, else the shared file.
 */
const allowlistFor = (dockerfile: string) => {
  const own = `${dockerfile}.dockerignore`;
  const file = readdirSync(imagesDir).includes(own) ? own : ".dockerignore";
  return {
    entries: readImageFile(file)
      .split("\n")
      .filter((line) => line.startsWith("!"))
      .map((line) => line.slice(1)),
    file,
  };
};

/**
 * Build variants: same connector image, a different argument-free default.
 *
 * A variant exists only where a deployment cannot pass a build argument. The
 * hosted Ads Sync runtime is that case, so it builds the file rather than the
 * mode.
 */
const dockerfileVariants = [
  {
    argument: "GSC_AUTH_MODE",
    provider: "google_search_console",
    reference: "Dockerfile.gsc",
    referenceMode: "refresh_token",
    variant: "Dockerfile.gsc.access-token",
    variantMode: "access_token",
  },
  {
    argument: "POSTGRES_SCHEMA_MODE",
    provider: "destination",
    reference: "Dockerfile.postgres",
    referenceMode: "airbyte_owned",
    variant: "Dockerfile.postgres.preprovisioned",
    variantMode: "preprovisioned",
  },
] as const;

/**
 * Everything from the first build instruction on; the headers differ by design.
 *
 * Throws rather than returning a tail when the marker is absent, so a lockstep
 * comparison can never pass by comparing two empty or near-empty slices.
 */
const dockerfileBody = (text: string) => {
  const start = text.indexOf("\nUSER root\n");
  if (start === -1) {
    throw new Error("Dockerfile has no USER root instruction to compare from");
  }
  return text.slice(start);
};

const wrapperSource = readImageFile("airbyte-source-server.py");
const wrapperVersion = /WRAPPER_VERSION = "(?<version>[^"]+)"/u.exec(
  wrapperSource
)?.groups?.version;

const runPython = (script: string, args: string[]) =>
  spawnSync("python3", [path.join(imagesDir, script), ...args], {
    encoding: "utf-8",
  });

const CLASS_MAGIC = Buffer.from([0xca, 0xfe, 0xba, 0xbe]);
const CLASS_NAME =
  "io/airbyte/integrations/destination/postgres/sql/PostgresDirectLoadSqlGenerator.class";
// The pinned constant embeds a 0x01 placeholder byte between "EXISTS " and ";".
const CREATE_SCHEMA_NEEDLE = Buffer.concat([
  Buffer.from("CREATE SCHEMA IF NOT EXISTS "),
  Buffer.from([0x01]),
  Buffer.from(";"),
]);

const jvmConstant = (bytes: Buffer) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

describe("connector Dockerfiles", () => {
  it("pins every FROM and AIRBYTE_CONNECTOR_IMAGE to the package digest", () => {
    for (const [key, file] of Object.entries(dockerfiles)) {
      const image =
        supportedImageVersions[key as keyof typeof supportedImageVersions];
      const dockerfile = readImageFile(file);
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/u);
      expect(
        [...dockerfile.matchAll(/^FROM (?<pin>\S+)(?: AS \S+)?$/gmu)].map(
          (from) => from.groups?.pin
        )
      ).toContain(image);
      expect(dockerfile).toContain(`AIRBYTE_CONNECTOR_IMAGE="${image}"`);
      expect(dockerfile).toContain(
        "COPY airbyte-source-server.py /app/airbyte-source-server.py"
      );
    }
  });

  it("restores the pinned upstream runtime user after privileged build steps", () => {
    for (const file of [
      ...Object.values(dockerfiles),
      ...dockerfileVariants.map(({ variant }) => variant),
    ]) {
      const users = [...readImageFile(file).matchAll(/^USER (?<user>\S+)$/gmu)]
        .map((match) => match.groups?.user)
        .filter((user): user is string => typeof user === "string");
      expect(users).toStrictEqual(["root", "airbyte"]);
    }
  });

  it("allowlists every COPY input in the ignore file its build reads", () => {
    expect(contextDockerfiles).toStrictEqual(
      expect.arrayContaining([
        ...Object.values(dockerfiles),
        ...dockerfileVariants.map(({ variant }) => variant),
      ])
    );
    for (const file of contextDockerfiles) {
      const { entries: allowlist, file: ignoreFile } = allowlistFor(file);
      expect(allowlist).toContain(ignoreFile);
      expect(allowlist).toContain(file);
      const copies = buildInputs(readImageFile(file));
      expect(copies.length).toBeGreaterThan(0);
      for (const src of copies) {
        expect(allowlist).toContain(src);
      }
    }
  });

  it("builds every Dockerfile wrangler.jsonc names from the shared .dockerignore, as wrangler deploy does", () => {
    // Wrangler pipes each Dockerfile to `docker build -f - <context>`, so its
    // build ignores `<Dockerfile>.dockerignore` and reads only the shared
    // file. A source that file excludes is missing, and the build fails.
    const { read } = deploymentFileAccess(path.join(imagesDir, ".."));
    const wrangler = read("wrangler.jsonc") ?? "";
    const built = [
      ...wrangler.matchAll(/"image": "\.\/images\/(?<file>[^"]+)"/gu),
    ]
      .map((match) => match.groups?.file)
      .filter((file): file is string => typeof file === "string");

    // Not vacuous: the deployment builds images, all from this context.
    expect(built.length).toBeGreaterThan(0);
    expect(contextDockerfiles).toStrictEqual(expect.arrayContaining(built));
    expect(wranglerBuildProblems(wrangler, read)).toStrictEqual([]);
  });

  it("applies exact-match patches only behind explicit build modes", () => {
    const gsc = readImageFile("Dockerfile.gsc");
    expect(gsc).toContain("ARG GSC_AUTH_MODE=refresh_token");
    expect(gsc).toContain(
      "access_token) python /app/patch-gsc-manifest-auth.py"
    );
    const postgres = readImageFile("Dockerfile.postgres");
    expect(postgres).toContain("ARG POSTGRES_SCHEMA_MODE=airbyte_owned");
    expect(postgres).toContain(
      "preprovisioned) python3 /app/patch-postgres-preprovisioned-schema.py"
    );
    expect(postgres).toContain("RUN sh /app/pin-postgres-java-cacerts.sh");
    expect(postgres).toContain("-Djavax.net.ssl.trustStore=/app/java-cacerts");
    expect(postgres).not.toMatch(/sslmode=(?:require|prefer|disable)/u);
    const microsoft = readImageFile("Dockerfile.microsoft-ads");
    expect(microsoft).toContain("ARG MICROSOFT_ADS_ENVIRONMENT=production");
    expect(microsoft).toContain(
      "sandbox) python /app/patch-microsoft-ads-sandbox-hosts.py /airbyte/integration_code"
    );
  });

  it("documents one build command that targets the consumer registry", () => {
    const script = readImageFile("build-images.sh");
    expect(script).toContain("IMAGE_REGISTRY:?");
    expect(script).toContain("--push");
    expect(script).toContain("docker buildx build");
    for (const file of contextDockerfiles) {
      expect(script).toContain(`"${file}"`);
    }
  });

  it("routes each mode build argument to only the image that declares it", () => {
    // Runs the real script against a recording `docker`. A variant whose
    // default is overridden back by the script would silently produce the
    // wrong image, which is exactly what an operator reproducing the hosted
    // build would not notice.
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-build-images-"));
    const log = path.join(dir, "calls.txt");
    writeFileSync(
      path.join(dir, "docker"),
      `#!/bin/sh\necho "$@" >> ${log}\n`,
      { mode: 0o755 }
    );
    const result = spawnSync(
      "bash",
      [path.join(imagesDir, "build-images.sh")],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          IMAGES:
            "gsc gsc-access-token postgres postgres-preprovisioned microsoft-ads meta",
          IMAGE_REGISTRY: "registry.example.com/ads-sync",
          PATH: `${dir}:${process.env.PATH ?? ""}`,
        },
      }
    );
    const calls = readFileSync(log, "utf-8").trim().split("\n");
    rmSync(dir, { force: true, recursive: true });

    expect(result.status).toBe(0);
    const callFor = (file: string) =>
      calls.find((call) => call.includes(`--file ${file} `));
    expect(callFor("Dockerfile.gsc")).toContain(
      "--build-arg GSC_AUTH_MODE=refresh_token"
    );
    expect(callFor("Dockerfile.gsc.access-token")).not.toContain("--build-arg");
    expect(callFor("Dockerfile.postgres")).toContain(
      "--build-arg POSTGRES_SCHEMA_MODE=airbyte_owned"
    );
    expect(callFor("Dockerfile.postgres")).not.toContain("GSC_AUTH_MODE");
    expect(callFor("Dockerfile.postgres.preprovisioned")).not.toContain(
      "--build-arg"
    );
    expect(callFor("Dockerfile.microsoft-ads")).toContain(
      "--build-arg MICROSOFT_ADS_ENVIRONMENT=production"
    );
    expect(callFor("Dockerfile.meta")).not.toContain("--build-arg");
  });

  it.each(dockerfileVariants)(
    "builds $variant with $argument=$variantMode and no build argument",
    ({
      argument,
      provider,
      reference,
      referenceMode,
      variant,
      variantMode,
    }) => {
      const referenceText = readImageFile(reference);
      const variantText = readImageFile(variant);

      // The whole point of the variant: an argument-free build is already the
      // right mode, because the deployment path that builds it cannot pass one.
      expect(variantText).toContain(`ARG ${argument}=${variantMode}`);
      expect(variantText).not.toContain(`ARG ${argument}=${referenceMode}`);

      // The reference default is a public contract; the variant must not move
      // it. Inverting this catches a "fix" that flips the shared default.
      expect(referenceText).toContain(`ARG ${argument}=${referenceMode}`);

      // Same connector image, and identical from the first build instruction
      // on, so the two builds can only differ in the mode.
      const image =
        supportedImageVersions[provider as keyof typeof supportedImageVersions];
      expect(variantText).toContain(`FROM ${image}\n`);
      expect(variantText).toContain(`AIRBYTE_CONNECTOR_IMAGE="${image}"`);
      expect(dockerfileBody(variantText)).toBe(dockerfileBody(referenceText));

      // Self-declared, so provider admission can tell a variant from the
      // reference instead of reporting two Dockerfiles for one provider.
      expect(variantText).toContain(
        `# ads-sync-build-variant-of: ${reference}\n`
      );
    }
  );
});

describe("patch-gsc-manifest-auth.py", () => {
  const upstreamManifest = `spec:
  connection_specification:
    properties:
      authorization:
        oneOf:
          - required:
          - client_id
          - client_secret
          - refresh_token
definitions:
  oauth_authenticator:
    type: OAuthAuthenticator
    client_id: "{{ config.get('authorization', {}).get('client_id') }}"
    client_secret: "{{ config.get('authorization', {}).get('client_secret') }}"
    refresh_token: "{{ config.get('authorization', {}).get('refresh_token') }}"
    token_refresh_endpoint: "https://oauth2.googleapis.com/token"
  other: value
`;
  const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-gsc-patch-"));

  afterAll(() => rmSync(dir, { force: true, recursive: true }));

  const patch = (manifest: string) => {
    const file = path.join(dir, `manifest-${Math.random()}.yaml`);
    writeFileSync(file, manifest);
    const result = runPython("patch-gsc-manifest-auth.py", [file]);
    return { file, result, text: readFileSync(file, "utf-8") };
  };

  it("rewrites the pinned authenticator to a bearer token", () => {
    const { result, text } = patch(upstreamManifest);
    expect(result.status).toBe(0);
    expect(text).toContain("type: BearerAuthenticator");
    expect(text).toContain(
      "api_token: \"{{ config.get('authorization', {}).get('access_token') }}\""
    );
    expect(text).toContain("          - access_token\n");
    expect(text).not.toContain("refresh_token");
    expect(text).toContain("other: value");
  });

  it("fails when the authenticator block drifted", () => {
    const drifted = upstreamManifest.replace(
      "token_refresh_endpoint",
      "token_endpoint"
    );
    const { result, text } = patch(drifted);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("authenticator block");
    expect(text).toBe(drifted);
  });

  it("fails when the required-fields block drifted", () => {
    const drifted = upstreamManifest.replace("- client_secret\n", "");
    const { result } = patch(drifted);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("required-fields block");
  });

  it("fails when the block appears more than once", () => {
    const { result } = patch(`${upstreamManifest}${upstreamManifest}`);
    expect(result.status).not.toBe(0);
  });
});

describe("patch-postgres-preprovisioned-schema.py", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-postgres-patch-"));

  afterAll(() => rmSync(dir, { force: true, recursive: true }));

  const buildJar = (classBytes: Buffer) => {
    const classFile = path.join(dir, `class-${Math.random()}.bin`);
    writeFileSync(classFile, classBytes);
    const jar = path.join(dir, `connector-${Math.random()}.jar`);
    const zip = spawnSync(
      "python3",
      [
        "-c",
        [
          "import sys, zipfile",
          "jar, cls, src = sys.argv[1:4]",
          "z = zipfile.ZipFile(jar, 'w')",
          "z.writestr('META-INF/MANIFEST.MF', 'Manifest-Version: 1.0')",
          "z.write(src, cls)",
          "z.close()",
        ].join("; "),
        jar,
        CLASS_NAME,
        classFile,
      ],
      { encoding: "utf-8" }
    );
    expect(zip.status).toBe(0);
    return jar;
  };

  const readClass = (jar: string) => {
    const read = spawnSync(
      "python3",
      [
        "-c",
        "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))",
        jar,
        CLASS_NAME,
      ],
      { encoding: "buffer" }
    );
    return read.stdout;
  };

  it("rewrites the pinned CREATE SCHEMA constant to a no-op", () => {
    const jar = buildJar(
      Buffer.concat([
        CLASS_MAGIC,
        jvmConstant(CREATE_SCHEMA_NEEDLE),
        jvmConstant(Buffer.from("CREATE TABLE IF NOT EXISTS ")),
      ])
    );
    chmodSync(jar, 0o640);
    const result = runPython("patch-postgres-preprovisioned-schema.py", [jar]);
    expect(result.status).toBe(0);
    const patched = readClass(jar);
    expect(patched.indexOf(CREATE_SCHEMA_NEEDLE)).toBe(-1);
    expect(patched.indexOf("SELECT 1 /* preprovisioned")).not.toBe(-1);
    expect(patched.indexOf("CREATE TABLE IF NOT EXISTS")).not.toBe(-1);
    expect(statSync(jar).mode.toString(8).slice(-3)).toBe("640");
  });

  it("fails when the constant is missing", () => {
    const jar = buildJar(
      Buffer.concat([CLASS_MAGIC, jvmConstant(Buffer.from("CREATE SCHEMA ;"))])
    );
    const original = readClass(jar);
    const result = runPython("patch-postgres-preprovisioned-schema.py", [jar]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("did not match exactly once");
    expect(readClass(jar).equals(original)).toBeTruthy();
  });

  it("fails when the constant appears twice", () => {
    const jar = buildJar(
      Buffer.concat([
        CLASS_MAGIC,
        jvmConstant(CREATE_SCHEMA_NEEDLE),
        jvmConstant(CREATE_SCHEMA_NEEDLE),
      ])
    );
    const result = runPython("patch-postgres-preprovisioned-schema.py", [jar]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("did not match exactly once");
  });

  it("fails when the constant length prefix drifted", () => {
    const jar = buildJar(
      Buffer.concat([CLASS_MAGIC, Buffer.from([0, 7]), CREATE_SCHEMA_NEEDLE])
    );
    const result = runPython("patch-postgres-preprovisioned-schema.py", [jar]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("length mismatch");
  });

  it("fails when the class is missing from the jar", () => {
    const jar = path.join(dir, "empty.jar");
    spawnSync("python3", [
      "-c",
      "import sys, zipfile; zipfile.ZipFile(sys.argv[1], 'w').close()",
      jar,
    ]);
    const result = runPython("patch-postgres-preprovisioned-schema.py", [jar]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("missing from jar");
  });
});

describe("pin-postgres-java-cacerts.sh", () => {
  it("fails when the source trust store is missing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-cacerts-"));
    const result = spawnSync(
      "sh",
      [
        path.join(imagesDir, "pin-postgres-java-cacerts.sh"),
        path.join(dir, "missing-cacerts"),
        path.join(dir, "java-cacerts"),
      ],
      { encoding: "utf-8" }
    );
    rmSync(dir, { force: true, recursive: true });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("missing");
  });
});

const listenOnFreePort = async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  let closePromise: Promise<void> | undefined;
  const closeServer = async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
  };
  const close = () => {
    closePromise ??= closeServer();
    return closePromise;
  };
  return { close, port };
};

const waitForHealth = async (base: string, attempt = 0): Promise<void> => {
  try {
    await fetch(`${base}/health`);
  } catch (error) {
    if (attempt >= 50) {
      throw error;
    }
    await setTimeout(100);
    await waitForHealth(base, attempt + 1);
  }
};

// A killed process whose parent already exited is re-parented to PID 1. Where
// PID 1 does not reap orphans (Claude cloud containers run `process_api` as
// init), it stays a zombie, and signal 0 still succeeds on a zombie. It has
// exited all the same, so its /proc state counts as exit on Linux.
const isZombie = (pid: number): boolean => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    return stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch {
    return false;
  }
};

const waitForProcessExit = async (pid: number, attempt = 0): Promise<void> => {
  try {
    process.kill(pid, 0);
  } catch {
    return;
  }
  if (isZombie(pid)) {
    return;
  }
  if (attempt >= 50) {
    throw new Error(`process ${pid} survived connector-session termination`);
  }
  await setTimeout(20);
  await waitForProcessExit(pid, attempt + 1);
};

describe("airbyte-source-server.py HTTP contract", () => {
  const startWrapper = async (env: Record<string, string>) => {
    const probe = await listenOnFreePort();
    const { port } = probe;
    await probe.close();
    const child = spawn(
      "python3",
      [path.join(imagesDir, "airbyte-source-server.py")],
      {
        env: {
          AIRBYTE_CONNECTOR_COMMAND: "true",
          AIRBYTE_CONNECTOR_IMAGE: "example/source-synthetic:0.0.1@sha256:0",
          AIRBYTE_CONNECTOR_SERVICE: "synthetic-source",
          AIRBYTE_WRAPPER_PORT: String(port),
          PATH: process.env.PATH ?? "",
          ...env,
        },
        stdio: ["ignore", "ignore", "inherit"],
      }
    );
    const base = `http://127.0.0.1:${port}`;
    await waitForHealth(base);
    return { base, stop: () => child.kill() };
  };

  it("reports connectorImage, wrapperVersion, and buildOptions on /metadata", async () => {
    const wrapper = await startWrapper({
      AIRBYTE_IMAGE_BUILD_OPTIONS: "gsc_auth_mode=refresh_token",
    });
    try {
      const response = await fetch(`${wrapper.base}/metadata`);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toStrictEqual({
        buildOptions: "gsc_auth_mode=refresh_token",
        connectorImage: "example/source-synthetic:0.0.1@sha256:0",
        service: "synthetic-source",
        status: "ok",
        wrapperVersion,
      });
      const missing = await fetch(`${wrapper.base}/unknown`);
      expect(missing.status).toBe(404);
    } finally {
      wrapper.stop();
    }
  });

  it("probes only allowlisted ports on /network-check", async () => {
    const target = await listenOnFreePort();
    const wrapper = await startWrapper({
      AIRBYTE_NETWORK_CHECK_PORTS: String(target.port),
    });
    try {
      const ok = await fetch(`${wrapper.base}/network-check`, {
        body: JSON.stringify({ host: "127.0.0.1", port: target.port }),
        method: "POST",
      });
      expect(ok.status).toBe(200);
      await expect(ok.json()).resolves.toStrictEqual({
        connected: true,
        trustStore: null,
      });

      const denied = await fetch(`${wrapper.base}/network-check`, {
        body: JSON.stringify({ host: "127.0.0.1", port: 5432 }),
        method: "POST",
      });
      expect(denied.status).toBe(400);

      const badHost = await fetch(`${wrapper.base}/network-check`, {
        body: JSON.stringify({ host: "", port: target.port }),
        method: "POST",
      });
      expect(badHost.status).toBe(400);

      await target.close();
      const refused = await fetch(`${wrapper.base}/network-check`, {
        body: JSON.stringify({ host: "127.0.0.1", port: target.port }),
        method: "POST",
      });
      expect(refused.status).toBe(502);
      await expect(refused.json()).resolves.toMatchObject({ connected: false });
    } finally {
      wrapper.stop();
      await target.close();
    }
  });

  it("streams source output through an artifact session and deletes it explicitly", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-wrapper-source-"));
    const connector = path.join(dir, "connector.sh");
    writeFileSync(
      connector,
      '#!/bin/sh\nprintf \'%s\\n\' \'{"type":"RECORD","record":{"stream":"rows","data":{"id":1}}}\'\nprintf \'%s\\n\' \'source diagnostic\' >&2\n',
      { mode: 0o755 }
    );
    const wrapper = await startWrapper({
      AIRBYTE_CONNECTOR_COMMAND: connector,
    });
    try {
      const created = await fetch(`${wrapper.base}/read-sessions`, {
        body: JSON.stringify({
          catalog: {},
          config: {},
          sessionId: "source-run-1",
        }),
        method: "POST",
      });
      expect(created.status).toBe(200);
      await expect(created.json()).resolves.toMatchObject({
        exitCode: 0,
        sessionId: "source-run-1",
        success: true,
      });

      const stdout = await fetch(
        `${wrapper.base}/sessions/source-run-1/stdout`
      );
      expect(stdout.headers.get("content-type")).toBe("application/x-ndjson");
      await expect(stdout.text()).resolves.toContain('"type":"RECORD"');
      await expect(
        fetch(`${wrapper.base}/sessions/source-run-1/stderr`).then((response) =>
          response.text()
        )
      ).resolves.toBe("source diagnostic\n");

      await expect(
        fetch(`${wrapper.base}/sessions/source-run-1`, {
          method: "DELETE",
        }).then((response) => response.status)
      ).resolves.toBe(204);
      await expect(
        fetch(`${wrapper.base}/sessions/source-run-1/stdout`).then(
          (response) => response.status
        )
      ).resolves.toBe(404);
    } finally {
      wrapper.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("kills the connector process group when an artifact exceeds its bound", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-wrapper-process-"));
    const connector = path.join(dir, "connector.sh");
    const pidFile = path.join(dir, "child.pid");
    writeFileSync(
      connector,
      `#!/bin/sh\nsleep 30 &\nprintf '%s' "$!" > '${pidFile}'\npython3 -c 'print("x" * 100000)'\nwait\n`,
      { mode: 0o755 }
    );
    const wrapper = await startWrapper({
      AIRBYTE_CONNECTOR_COMMAND: connector,
      AIRBYTE_MAX_ARTIFACT_BYTES: "128",
    });
    let childPid: number | undefined;
    try {
      const response = await fetch(`${wrapper.base}/read-sessions`, {
        body: JSON.stringify({
          catalog: {},
          config: {},
          sessionId: "oversized-process-tree",
        }),
        method: "POST",
      });
      expect(response.status).toBe(413);
      childPid = Number(readFileSync(pidFile, "utf-8"));
      await expect(waitForProcessExit(childPid)).resolves.toBeUndefined();
    } finally {
      if (childPid !== undefined) {
        try {
          process.kill(childPid, "SIGKILL");
        } catch {
          // The expected path already terminated the whole process group.
        }
      }
      await fetch(`${wrapper.base}/sessions/oversized-process-tree`, {
        method: "DELETE",
      });
      wrapper.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("accepts destination messages as a streamed NDJSON request body", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-wrapper-dest-"));
    const connector = path.join(dir, "connector.sh");
    writeFileSync(connector, "#!/bin/sh\ncat\n", { mode: 0o755 });
    const wrapper = await startWrapper({
      AIRBYTE_CONNECTOR_COMMAND: connector,
    });
    try {
      const created = await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({
          catalog: {},
          config: {},
          sessionId: "destination-run-1",
        }),
        method: "POST",
      });
      expect(created.status).toBe(201);

      const messages = `${'{"type":"RECORD","record":{"stream":"rows","data":{"id":1}}}'}\n`;
      const written = await fetch(
        `${wrapper.base}/write-sessions/destination-run-1/messages`,
        {
          body: messages,
          headers: {
            "content-type": "application/x-ndjson",
            "x-airbyte-content-length": String(Buffer.byteLength(messages)),
          },
          method: "POST",
        }
      );
      expect(written.status).toBe(200);
      await expect(written.json()).resolves.toMatchObject({
        exitCode: 0,
        inputLength: Buffer.byteLength(messages),
        sessionId: "destination-run-1",
        success: true,
      });
      await expect(
        fetch(`${wrapper.base}/sessions/destination-run-1/stdout`).then(
          (response) => response.text()
        )
      ).resolves.toBe(messages);
    } finally {
      await fetch(`${wrapper.base}/sessions/destination-run-1`, {
        method: "DELETE",
      });
      wrapper.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("decodes a chunked destination request before invoking the connector", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-wrapper-chunked-"));
    const connector = path.join(dir, "connector.sh");
    writeFileSync(connector, "#!/bin/sh\ncat\n", { mode: 0o755 });
    const wrapper = await startWrapper({
      AIRBYTE_CONNECTOR_COMMAND: connector,
    });
    try {
      await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({
          catalog: {},
          config: {},
          sessionId: "destination-chunked-1",
        }),
        method: "POST",
      });
      const messages = `${'{"type":"RECORD","record":{"stream":"rows","data":{"id":1}}}'}\n`;
      const split = Math.floor(messages.length / 2);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from(messages.slice(0, split)));
          controller.enqueue(Buffer.from(messages.slice(split)));
          controller.close();
        },
      });
      const written = await fetch(
        `${wrapper.base}/write-sessions/destination-chunked-1/messages`,
        {
          body,
          duplex: "half",
          headers: {
            "content-type": "application/x-ndjson",
            "x-airbyte-content-length": String(Buffer.byteLength(messages)),
          },
          method: "POST",
        } as RequestInit & { duplex: "half" }
      );
      expect(written.status).toBe(200);
      await expect(written.json()).resolves.toMatchObject({
        inputLength: Buffer.byteLength(messages),
        success: true,
      });
      await expect(
        fetch(`${wrapper.base}/sessions/destination-chunked-1/stdout`).then(
          (response) => response.text()
        )
      ).resolves.toBe(messages);
    } finally {
      await fetch(`${wrapper.base}/sessions/destination-chunked-1`, {
        method: "DELETE",
      });
      wrapper.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("deletes unused write-session credentials with the session", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ads-sync-wrapper-cleanup-"));
    const wrapper = await startWrapper({ TMPDIR: dir });
    try {
      const created = await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({
          catalog: {},
          config: { password: "temporary-secret" },
          sessionId: "unused-write-session",
        }),
        method: "POST",
      });
      expect(created.status).toBe(201);
      expect(readdirSync(dir).length).toBeGreaterThan(0);

      const deleted = await fetch(
        `${wrapper.base}/sessions/unused-write-session`,
        { method: "DELETE" }
      );

      expect(deleted.status).toBe(204);
      expect(readdirSync(dir)).toStrictEqual([]);
    } finally {
      wrapper.stop();
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("rejects destination input above the configured disk bound", async () => {
    const wrapper = await startWrapper({
      AIRBYTE_MAX_DESTINATION_INPUT_BYTES: "4",
    });
    try {
      await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({ catalog: {}, config: {}, sessionId: "bounded" }),
        method: "POST",
      });
      const response = await fetch(
        `${wrapper.base}/write-sessions/bounded/messages`,
        { body: "12345", method: "POST" }
      );
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        error: expect.stringContaining("configured 4-byte limit"),
        sessionId: "bounded",
      });
    } finally {
      await fetch(`${wrapper.base}/sessions/bounded`, { method: "DELETE" });
      wrapper.stop();
    }
  });

  it("requires config and catalog objects on session creation", async () => {
    const wrapper = await startWrapper({});
    try {
      const responses = await Promise.all(
        ["/read-sessions", "/write-sessions"].map((route) =>
          fetch(`${wrapper.base}${route}`, {
            body: JSON.stringify({ config: {} }),
            method: "POST",
          })
        )
      );
      for (const response of responses) {
        expect(response.status).toBe(400);
      }
      const noBody = await fetch(`${wrapper.base}/check`, { method: "POST" });
      expect(noBody.status).toBe(400);
    } finally {
      wrapper.stop();
    }
  });

  it.each(["run_read_session", "create_write_session"])(
    "unlinks the config file when a later temp-file write fails in %s",
    (route) => {
      // Drives the handler in-process: the second write_json raises after the
      // config file exists, and the config file must not survive.
      const script = [
        "import os, sys, importlib.util",
        "os.environ.setdefault('AIRBYTE_CONNECTOR_COMMAND', 'true')",
        "os.environ.setdefault('AIRBYTE_CONNECTOR_IMAGE', 'example/x:0@sha256:0')",
        "os.environ.setdefault('AIRBYTE_CONNECTOR_SERVICE', 'x')",
        "spec = importlib.util.spec_from_file_location('wrapper', sys.argv[1])",
        "wrapper = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(wrapper)",
        "handler = wrapper.Handler.__new__(wrapper.Handler)",
        "written = []",
        "original = wrapper.Handler.write_json",
        "def failing_write(self, value):",
        "    if written:",
        "        raise OSError('disk full')",
        "    path = original(self, value)",
        "    written.append(path)",
        "    return path",
        "handler.write_json = failing_write.__get__(handler)",
        "handler.read_json_object = lambda: {'config': {'refresh_token': 'secret'}, 'catalog': {}, 'sessionId': 'test-session'}",
        "handler.run_airbyte_session = lambda *a, **k: (_ for _ in ()).throw(AssertionError('connector must not run'))",
        "try:",
        "    getattr(handler, sys.argv[2])()",
        "except OSError as error:",
        "    assert str(error) == 'disk full', error",
        "else:",
        "    raise SystemExit('expected the failed write to raise')",
        "assert len(written) == 1, written",
        "assert not os.path.exists(written[0]), 'config file survived: ' + written[0]",
        "print('cleaned')",
      ].join("\n");
      const result = spawnSync(
        "python3",
        ["-c", script, path.join(imagesDir, "airbyte-source-server.py"), route],
        { encoding: "utf-8" }
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("cleaned");
    }
  );

  it("reports a too-small connector timeout budget instead of running an opaque timeout", async () => {
    const wrapper = await startWrapper({
      AIRBYTE_READ_TIMEOUT_SECONDS: "45",
      AIRBYTE_WRITE_TIMEOUT_SECONDS: "60",
    });
    try {
      const read = await fetch(`${wrapper.base}/read-sessions`, {
        body: JSON.stringify({ catalog: {}, config: {}, sessionId: "read" }),
        method: "POST",
      });
      expect(read.status).toBe(500);
      await expect(read.json()).resolves.toStrictEqual({
        args: ["read", "--config", "<config>", "--catalog", "<config>"],
        error: "Connector timeout budget is too small",
        minimumTimeoutSeconds: 60,
        timeoutSeconds: 45,
      });

      const create = await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({ catalog: {}, config: {}, sessionId: "write" }),
        method: "POST",
      });
      expect(create.status).toBe(201);
      const write = await fetch(
        `${wrapper.base}/write-sessions/write/messages`,
        {
          body: "",
          method: "POST",
        }
      );
      expect(write.status).toBe(500);
      await expect(write.json()).resolves.toMatchObject({
        error: "Connector timeout budget is too small",
        minimumTimeoutSeconds: 90,
        timeoutSeconds: 60,
      });
    } finally {
      wrapper.stop();
    }
  });

  it("refuses a destination write budget the stream lease would not outlive", async () => {
    // An interrupted run keeps its unexpired lease so an orphaned write can
    // finish first (#1577). That holds only while the write budget stays
    // well inside the two-hour lease.
    const wrapper = await startWrapper({
      AIRBYTE_WRITE_TIMEOUT_SECONDS: "3601",
    });
    try {
      const create = await fetch(`${wrapper.base}/write-sessions`, {
        body: JSON.stringify({ catalog: {}, config: {}, sessionId: "write" }),
        method: "POST",
      });
      expect(create.status).toBe(201);
      const write = await fetch(
        `${wrapper.base}/write-sessions/write/messages`,
        {
          body: "",
          method: "POST",
        }
      );
      expect(write.status).toBe(500);
      await expect(write.json()).resolves.toStrictEqual({
        args: ["write", "--config", "<config>", "--catalog", "<config>"],
        error: "Connector write budget exceeds the stream lease",
        maximumTimeoutSeconds: 3600,
        timeoutSeconds: 3601,
      });
    } finally {
      wrapper.stop();
    }
  });
});
