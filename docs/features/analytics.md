# Analytics

[PostHog](https://posthog.com/) loads only after a visitor allows it in the consent banner, and only on the hostnames you list. Pageviews are cleaned of query secrets, search terms and unknown paths before they leave the browser, and signed-in users are identified by id only. Visitors can change their choice later from the footer or their account settings.

Analytics is off until you set the PostHog variables. Preview builds made by `apps/web/scripts/deploy.ts` get those values blanked, so a preview stays off.

## Where to start in the code

- [PostHog analytics guide](../setup/analytics/posthog.md): setup, the managed reverse proxy, and the limits of the numbers
- [`apps/web/src/lib/analytics/`](../../apps/web/src/lib/analytics/): consent, the hostname fence, and pageview sanitizing
- [Environment variables](../reference/environment.md): `PUBLIC_POSTHOG_API_KEY`, `PUBLIC_POSTHOG_HOST`, and `PUBLIC_POSTHOG_ALLOWED_HOSTS`

## Product tours

The app shell ships one tour, `app-shell`, that a new user sees once and anyone restarts from the user menu. Outcomes persist per user in Convex, not in PostHog. To add a tour or a step:

1. Add the tour id to `TOUR_IDS` and each step id to `TourStepId` in [`productTours.ts`](../../packages/backend/confect/schemas/productTours.ts).
2. Point each step's `anchor` at a selector inside the sidebar. Reuse a `data-testid` or add a `data-tour` attribute.
3. Add the step to the tour constant in [`tours.ts`](../../apps/web/src/lib/components/tour/tours.ts). `audience: 'admin'` hides it from other roles.
4. Add the title and body keys to every locale file in `packages/product-config/src/i18n/`.

The tour sends three event types. Every event carries `tour_id`, `trigger` (`auto` or `menu`), `step_count` and `role_scope` (`admin` or `member`).

| Event                      | When                                              | Extra properties         |
| -------------------------- | ------------------------------------------------- | ------------------------ |
| `product_tour_started`     | The first step appears                            |                          |
| `product_tour_step_viewed` | A step appears for the first time in the run      | `step_number` (1-based)  |
| `product_tour_finished`    | Done, Skip, Escape, or a navigation to a new page | `outcome`, `step_number` |

A PostHog funnel from `product_tour_started` through `product_tour_step_viewed` filtered by `step_number` to `product_tour_finished` with `outcome = completed` shows where users drop off. Break it down by `role_scope`, since admins see one more step. The funnel counts intent, not saved outcomes: the finished event leaves before the server confirms the outcome, and the analytics route gate can drop an event sent around an accepted navigation. Nothing queues or resends these events. A run that the user abandons by reload or tab close, or that never shows its first step, sends no finished event. An automatic start after an abandoned run resumes at the saved step, so that run's first `product_tour_step_viewed` carries the saved `step_number`.
