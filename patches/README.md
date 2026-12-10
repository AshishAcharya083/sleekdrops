# patches

`pnpm` patches applied to third-party packages on install, registered under `patchedDependencies` in `pnpm-workspace.yaml`.

## `@getdevteam__analytics-web@0.13.4.patch`

Makes the in-app feedback screenshot show what the visitor is looking at on a scrolled page.

Published `@getdevteam/analytics-web@0.13.4` applies the window's scroll offset twice when it captures the viewport.
It translates the cloned document by `-scrollX`/`-scrollY`, and it also turns on modern-screenshot's `restoreScrollPosition`, which shifts the clone again because the root element's own `scrollTop` is the window's scroll.
On any scrolled article the screenshot therefore shows the page twice as far down - the footer, the author box or a blank sheet - and the admin panel, which scrolls its document too, has the same fault.

The patch drops the translate from the ESM and CJS builds of the feedback chunk (`dist/feedback-*.js` and `dist/feedback-*.cjs`).
`restoreScrollPosition` stays, so the window's scroll is applied once and inner scroll containers keep their own offsets.
The source maps are left as published, so a mapped line in the feedback chunk below the removed line is one line off.

The patch is pinned to 0.13.4.
A patch applies to one exact version, so a catalog bump that keeps the entry fails the install with `ERR_PNPM_UNUSED_PATCH` instead of silently dropping the fix.
`a scrolled page is captured where the visitor is looking` in `apps/sleekdrops/src/lib/analytics-feedback.test.ts` drives the installed SDK's capture and fails while the scroll is applied twice, so it says whether a new release still needs the patch.

### Removing it

Once the SDK ships a release that applies the scroll offset once:

1. Bump `@getdevteam/analytics-web` in the `catalog:` of `pnpm-workspace.yaml`.
2. Delete its `patchedDependencies` entry from `pnpm-workspace.yaml` and delete this patch.
3. Run `pnpm install` and commit `pnpm-lock.yaml`.
   If the scrolled-page capture test then fails, the release still applies the offset twice: re-base the patch onto it instead.
4. If no patch is left, drop the `COPY patches patches/` line from the `Dockerfile`, which only exists so the agent image's filtered install can hash the registered patches.
