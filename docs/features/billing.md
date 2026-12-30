# Billing

Users pick a plan on the pricing page, pay through a Stripe checkout, and from then on the limits of that plan apply. Each plan says how many of a metered action a user may take per month. When a user runs low, the app warns them; when they run out, a free user gets an upgrade button and a paying user a notice.

Billing runs on [Autumn](https://docs.useautumn.com/welcome), which sits on top of Stripe, so plans and usage gates need no webhook handlers of your own. The sample Free and Pro plans in `packages/backend/autumn.config.ts` show both a metered and an unlimited gate. A gate that cannot reach Autumn refuses the action instead of letting it through.

Define your own plans in `packages/backend/autumn.config.ts`, or generate a starter config at [app.useautumn.com/sandbox/quickstart](https://app.useautumn.com/sandbox/quickstart).

The pricing page and its Markdown take the price, billing interval and community-message allowance of the active `free` and `pro` plans from the default export of `packages/backend/autumn.config.ts`, the catalog the Autumn CLI pushes and pulls. The plan names stay in the translations, which the billing emails share. A list-price change edits the config alone. Autumn charges a base price in the organisation's default currency, and a plan states no currency, so `BASE_CURRENCY` in [`apps/web/src/lib/server/pricing.ts`](../../apps/web/src/lib/server/pricing.ts) names it for display. Set it to the default currency of your Autumn organisation.

`useCustomer()` gives the browser the ID and status of each plan and the `balance`, `usage` and `included_usage` of each feature. To show another field, add it to `browserCustomer` in `packages/backend/confect/autumn.ts` and to the return schema in `packages/backend/confect/autumn.spec.ts`.

## Emails about customers

With the Autumn webhook connected, admins get one email with the customer's journey each time a paid plan starts, ends or starts again:

- **New customer**: the first payment.
- **Cancellation**: a customer cancels and keeps access until the period ends, also while a payment is overdue.
- **Lost customer**: a plan ended and no cancellation email announced it. The subject says whether the payment failed or the plan was canceled.
- **Returning customer**: the first payment after an earlier plan ended.

The cancellation and the lost-customer email list the declined charges. A daily check compares Autumn's plans with the emails that went out, so a lost webhook delays an email by at most a day. Customers get none of these emails. [Admin customer emails](../setup/admin-notifications/customer-emails.md) covers the setup and the limits.

## Where to start in the code

- [`packages/backend/autumn.config.ts`](../../packages/backend/autumn.config.ts): features and plans
- [`packages/backend/confect/autumn.ts`](../../packages/backend/confect/autumn.ts): the backend client every gate goes through
- [Pricing page](../../apps/web/src/routes/%5B%5Blang%5D%5D/%28marketing%29/pricing/)
- [Checkout components](../../apps/web/src/lib/components/billing/) and the [quota banner](../../apps/web/src/lib/components/message-quota-banner.svelte)
- [`.agents/skills/autumn-best-practices/SKILL.md`](../../.agents/skills/autumn-best-practices/SKILL.md): conventions for changing plans and gates
- [Environment variables](../reference/environment.md): `AUTUMN_SECRET_KEY` and `AUTUMN_WEBHOOK_SECRET`
