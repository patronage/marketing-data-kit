import { Container } from "@cloudflare/containers";

export class AirbyteTiktokAdsSourceContainer extends Container {
  override defaultPort = 8080;
  override sleepAfter = "2m";
}
