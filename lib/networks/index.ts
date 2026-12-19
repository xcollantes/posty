import type { NetworkId } from "./catalog";
import type { Network } from "./types";
import { bluesky } from "./bluesky";
import { deviantart } from "./deviantart";
import { discord } from "./discord";
import { facebook } from "./facebook";
import { fanvue } from "./fanvue";
import { googlebusiness } from "./googlebusiness";
import { instagram } from "./instagram";
import { linkedin } from "./linkedin";
import { mastodon } from "./mastodon";
import { patreon } from "./patreon";
import { pinterest } from "./pinterest";
import { subscribestar } from "./subscribestar";
import { telegram } from "./telegram";
import { threads } from "./threads";
import { tiktok } from "./tiktok";
import { x } from "./x";
import { xenforo } from "./xenforo";
import { youtube } from "./youtube";

export const networks: Record<NetworkId, Network> = {
  facebook,
  instagram,
  threads,
  x,
  linkedin,
  pinterest,
  youtube,
  googlebusiness,
  tiktok,
  deviantart,
  fanvue,
  patreon,
  subscribestar,
  bluesky,
  mastodon,
  telegram,
  discord,
  xenforo,
};

export function getNetwork(id: string): Network {
  const n = networks[id as NetworkId];
  if (!n) throw new Error(`Unknown network: ${id}`);
  return n;
}
