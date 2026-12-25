# Admin customer emails

Admins can get an email with a timeline of what a customer did each time an eligible plan starts, ends or starts again: for a new customer, a cancellation, a lost customer and a returning customer. Autumn tells the app through its webhook that billing changed; the app then reads the customer's plans, invoices and declined charges from Autumn and decides for itself. The eligible plans, the delay after payment, the lookback, the age limits and the recipient limits live in [`policy.ts`](../../../packages/backend/confect/admin/customerNotifications/policy.ts).

**One email per end.** A cancellation is reported when the customer cancels, and the end of that plan is not reported again. A plan that ends without such an email is reported as a lost customer: after failed payments, or when the plan ended at once. A customer who cancels, resumes and leaves later is reported twice, because these are two events. A change between eligible plans is not an end. An end is reported a few minutes after it, because Autumn records a change of plan as an end and a new start.

**Declined charges.** They come from Autumn's request log. When Autumn cannot serve the log, a cancellation or lost-customer email waits for 36 hours. The next daily check then sends it without them.

**Daily check.** Once a day the app compares the plan lists of Autumn with the emails that went out and reports what is missing. A lost webhook delays an email by at most a day. The check writes nothing when nothing is missing. It never opens the founder cancellation email, which only a webhook does.

**Closed accounts.** An account can close only after its paid plan is canceled, so the cancellation email has already reported that customer.

This guide covers what the code cannot: the Autumn dashboard, enabling and pausing, what is kept, and how to roll back.

## Setup

1. Configure billing first (`AUTUMN_SECRET_KEY`); the webhook reads each customer with it.
2. In the Autumn dashboard, add a webhook endpoint for `https://<your-deployment>.convex.site/autumn-webhook` and subscribe it to both `billing.updated` and `customer.products.updated`. The template's checkout uses Autumn's older attach API, and a first purchase through it sent only `customer.products.updated` in the Autumn sandbox (observed 2026-10-10), even though the dashboard marks that event deprecated. Every other event type is acknowledged and ignored.
3. Copy the endpoint's signing secret (it starts with `whsec_`) and set it on Convex: `bunx convex env set AUTUMN_WEBHOOK_SECRET <secret> --prod`. Until it is set, every delivery gets a 503 and nothing is admitted.
4. Optionally set `ADMIN_TIME_ZONE` to an IANA name such as `Europe/Berlin`. Times in the emails use UTC when it is unset or unknown.
5. Each admin chooses in `/admin/settings` whether they get the emails, with one setting for new and returning customers and one for cancellations and lost customers. Both are on by default.

**Existing customers.** Plans that ended more than 7 days before the app first sees them are never reported. A customer who already pays, also one who came back earlier, is emailed once, on their next billing webhook after you set the secret, and once more if that read shows a scheduled cancellation. The daily check reports only payments and cancellations of the last 7 days. Set the secret when that is acceptable, for example right after launch or after telling the admins.

**Testing a delivery.** Send a test event from the endpoint page in the Autumn sandbox and check its attempts there. A 2xx means the delivery was handled. A 503 means a retry may fix it: Svix redelivers on its own schedule, and the Convex logs name the cause with a fixed code such as `autumn_timeout` or `webhook_not_configured`. The email follows seconds later from its own job, `observeCustomer`, which logs its failures with a code and tries again up to three times. A 400 (`webhook_payload_malformed`) means the payload carried no usable customer id; redelivery will not change that. A 401 is a signature mismatch: compare the secret with the endpoint's.

## What is kept, and for how long

- The ledger keeps one row per reported start, cancellation and end of a plan, with the billing facts and the time window the email showed, until the customer's account is deleted.
- The email bodies stay in the Resend component until you clear them. The template schedules no cleanup; run `cleanupOldEmails` and `cleanupAbandonedEmails` from the Resend component in the Convex dashboard, or schedule them as the [component README](https://github.com/get-convex/resend#data-retention) shows.
- The existing `/resend-webhook` handler logs every delivery event of these emails and stores it in `emailEvents`, as for every other email. Nothing deletes those rows or logs automatically.
- Copies in the admins' inboxes cannot be recalled.

Deleting a customer's account deletes their ledger rows, cancels a send that has not started and any email the Resend component has not handed to Resend yet, and clears the journey facts recorded for them. It does not cover the three items above.

## Rollback

Work from consumers to producers. "No job" below means the Convex dashboard's scheduled functions show no pending or in-progress entry for that function.

1. **Pause.** Unset `AUTUMN_WEBHOOK_SECRET`. New deliveries get a 503 and Svix keeps retrying until it gives up, so they can be replayed from the Autumn dashboard later. Admission and the daily check refuse from that moment, including deliveries that were verified before. Then cancel the pending `sendNewCustomer`, `sendCancellation` and `sendLostCustomer` jobs, or let them run; no new ones appear. Pending `observeCustomer` jobs do nothing while the secret is unset. This also stops new founder cancellation emails; pending `resolveFounderCancellationBilling` jobs still send unless you switch the cancellation email off in `/admin/settings`.
2. **Revert the emails.** Keep `sendNewCustomer`, `sendCancellation`, `sendLostCustomer`, `observeCustomer` and `observeDaily` registered (a no-op is enough) until no job references them. Keep the erasure functions and the ledger table as long as a deleted user's ledger rows or journey facts can remain, so a blocked erasure stays recoverable. Never delete ledger rows to stop emails: each deleted row lets that customer be emailed again for the same payment, cancellation or end.
3. **Revert the journey capture** only after nothing reads it. Keep `markMessageSettled` registered (a no-op that still checks that the owner exists is enough) until no `enforceAndTrackMessageUsage` job from before the revert is in progress. Keep the stored fields and tables declared until a reviewed cleanup removes the data, and never delete `journeyCaptureStarts` rows. When you later enable a reverted capture again, set each affected row's `startedAt` to the time of that deploy in the same step, so emails say "recorded since" that time instead of claiming the gap was recorded.

An erasure that keeps failing logs `journey_erasure_blocked` with the user id and leaves its rows in place. After fixing the cause, rerun it with `bunx convex run admin/journey/erasure:continueErasure '{"userId":"<id>","step":"ledger","attempt":1}' --prod`.
