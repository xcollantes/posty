// SubscribeStar's API is read-only, and its terms ban bots, scripts and
// browser automation, even on your own account. So Posty never contacts it:
// it reminds you when a post is due and you finish it on SubscribeStar.
import { NETWORKS } from "./catalog";
import { NetworkError } from "./http";
import { listOf } from "./options";
import type { Network } from "./types";

// Reason: the adult site is moving from .adult to .art, so both work.
const PAGE = /^https:\/\/(?:www\.)?subscribestar\.(?:adult|art)\/([\w.-]+)\/?(?:[?#].*)?$/i;

export const subscribestar: Network = {
  id: "subscribestar",
  info: NETWORKS.subscribestar,
  connect: {
    kind: "form",
    fields: [
      { name: "page", label: "Your page", type: "url", placeholder: "https://subscribestar.adult/you" },
      {
        name: "tiers",
        label: "Your tiers",
        type: "text",
        placeholder: "Free, Gold",
        // ponytail: typed in, since the API documents no way to list tiers. A
        // name can't contain a comma, as that's how picked tiers are stored.
        help: "Tier names as on SubscribeStar, separated with commas. To change them later, connect the same page again.",
      },
    ],
    async verify(input) {
      const page = (input.page ?? "").trim();
      const name = PAGE.exec(page)?.[1];
      if (!name) {
        throw new NetworkError("Enter your page's address, like https://subscribestar.adult/you");
      }
      const tiers = [...new Set(listOf(input.tiers))];
      if (!tiers.length) throw new NetworkError("Enter at least one tier");
      return [
        {
          providerAccountId: name.toLowerCase(),
          name,
          accessToken: "", // there's no login to keep
          meta: {
            profileUrl: `${new URL(page).origin}/${name}`,
            tiers: tiers.map((tier) => ({ value: tier, label: tier })),
          },
        },
      ];
    },
  },

  // The worker never calls this: `byHand` networks stop at a reminder.
  async publish() {
    throw new NetworkError("SubscribeStar posts are finished by hand");
  },
};
