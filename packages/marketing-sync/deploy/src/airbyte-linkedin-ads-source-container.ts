import { Container } from "@cloudflare/containers";

export class AirbyteLinkedinAdsSourceContainer extends Container {
  override defaultPort = 8080;
  override sleepAfter = "2m";
}
