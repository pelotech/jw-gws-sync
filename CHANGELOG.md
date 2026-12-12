# Changelog

## [0.7.0](https://github.com/pelotech/jw-gws-sync/compare/v0.6.0...v0.7.0) (2026-12-12)


### Features

* **sync:** office as Building ID, home city as work address ([#41](https://github.com/pelotech/jw-gws-sync/issues/41)) ([992c6e5](https://github.com/pelotech/jw-gws-sync/commit/992c6e5b8fa7216e61e1547a6f557788ba987058))

## [0.6.0](https://github.com/pelotech/jw-gws-sync/compare/v0.5.2...v0.6.0) (2026-12-12)


### Features

* **sync:** sign leavers out, revoke app access, hide them from the directory ([#39](https://github.com/pelotech/jw-gws-sync/issues/39)) ([f32b561](https://github.com/pelotech/jw-gws-sync/commit/f32b561ad7517ac4a698701f1f132e911577db20))
* **sync:** type of employee, and listed Justworks fields into Google custom fields ([#37](https://github.com/pelotech/jw-gws-sync/issues/37)) ([72f740b](https://github.com/pelotech/jw-gws-sync/commit/72f740b08c241f626ada9ee52cd2959a6f3485cb))


### Bug Fixes

* **sync:** suspend leavers after their last day; simpler sync code and docs ([#40](https://github.com/pelotech/jw-gws-sync/issues/40)) ([a49285c](https://github.com/pelotech/jw-gws-sync/commit/a49285c12db20b5905cf0f697e7a37ab9a9b844e))

## [0.5.2](https://github.com/pelotech/jw-gws-sync/compare/v0.5.1...v0.5.2) (2026-12-11)


### Bug Fixes

* **groups:** wait for a new group before adding its members ([#35](https://github.com/pelotech/jw-gws-sync/issues/35)) ([135545a](https://github.com/pelotech/jw-gws-sync/commit/135545abfad7bfc78fd883616d91d81ff6c33832))

## [0.5.1](https://github.com/pelotech/jw-gws-sync/compare/v0.5.0...v0.5.1) (2026-12-11)


### Bug Fixes

* **groups:** skip group members without an email ([#32](https://github.com/pelotech/jw-gws-sync/issues/32)) ([955b01d](https://github.com/pelotech/jw-gws-sync/commit/955b01d9092c50c2c4564d53c8bfe9c1fdd797b3))
* **sync:** add the + to work phones that carry a country code ([#33](https://github.com/pelotech/jw-gws-sync/issues/33)) ([fad4adb](https://github.com/pelotech/jw-gws-sync/commit/fad4adb6fb3766da2e7dc55a0800d135e907b3ed))

## [0.5.0](https://github.com/pelotech/jw-gws-sync/compare/v0.4.0...v0.5.0) (2026-12-11)


### Features

* sync history, managers, everyone and contractors groups, change emails ([#28](https://github.com/pelotech/jw-gws-sync/issues/28)) ([41af401](https://github.com/pelotech/jw-gws-sync/commit/41af4013e3d13e9038e1ddd94e3e9deb5f62fcfb))
* **sync:** email a sync's errors to the sender and admins ([#26](https://github.com/pelotech/jw-gws-sync/issues/26)) ([a489e7b](https://github.com/pelotech/jw-gws-sync/commit/a489e7b636af97b89966dc86becfd23189d4c0f5))
* **sync:** first-day welcome email and last-day notice to the manager ([#31](https://github.com/pelotech/jw-gws-sync/issues/31)) ([f3642ea](https://github.com/pelotech/jw-gws-sync/commit/f3642ea7317f50ba488edca6d28527ea4d3a97b6))
* **sync:** location, employee ID, start date and photo from Justworks ([#29](https://github.com/pelotech/jw-gws-sync/issues/29)) ([ba5e8a8](https://github.com/pelotech/jw-gws-sync/commit/ba5e8a893d899f6d579a20740b9b9552383a8061))
* **webapp:** sync contractors, with the work email from their notes ([#25](https://github.com/pelotech/jw-gws-sync/issues/25)) ([fa1ab8b](https://github.com/pelotech/jw-gws-sync/commit/fa1ab8bbd5cf93d3f98f1a08b89ca73e690e1b76))


### Bug Fixes

* **admin:** list accounts matched by address for welcome emails ([#24](https://github.com/pelotech/jw-gws-sync/issues/24)) ([6476ccc](https://github.com/pelotech/jw-gws-sync/commit/6476cccd0589f674c28b5ac43422e3711c3bd75f))
* **chart:** no cert-manager issuer by default on the Ingress ([#22](https://github.com/pelotech/jw-gws-sync/issues/22)) ([c1c2d9a](https://github.com/pelotech/jw-gws-sync/commit/c1c2d9aca1b2572b721ae0268943cb24e22be37b))


### Refactors

* review cleanup — less duplication, derived types, secrets marked on settings ([#27](https://github.com/pelotech/jw-gws-sync/issues/27)) ([0ed45e9](https://github.com/pelotech/jw-gws-sync/commit/0ed45e9da4a06ec931f3b582eded66712ecc7047))

## [0.4.0](https://github.com/pelotech/jw-gws-sync/compare/v0.3.0...v0.4.0) (2026-12-11)


### Features

* **chart:** create the credentials Secret from `secrets` values ([#16](https://github.com/pelotech/jw-gws-sync/issues/16)) ([155985e](https://github.com/pelotech/jw-gws-sync/commit/155985e2f7483faa60d679b8cd61d462efdd7339))
* **sync:** email new accounts their sign-in steps ([#21](https://github.com/pelotech/jw-gws-sync/issues/21)) ([abebdb2](https://github.com/pelotech/jw-gws-sync/commit/abebdb2d8880e08bbfe0af77ade96f654b6cd2a1))
* **webapp:** get an authenticator code from a setup key on the admin page ([#19](https://github.com/pelotech/jw-gws-sync/issues/19)) ([8c7e120](https://github.com/pelotech/jw-gws-sync/commit/8c7e1200afacaf85c0b0edb7dfc85cbd2e320147))


### Bug Fixes

* review pass — cross-site posts, sync numbers, no pasted sessions, simpler code ([#20](https://github.com/pelotech/jw-gws-sync/issues/20)) ([216384c](https://github.com/pelotech/jw-gws-sync/commit/216384cc6967cfef4cfaedd66704d97d68556110))


### Docs

* least-privilege Justworks account and a docs tidy-up ([#18](https://github.com/pelotech/jw-gws-sync/issues/18)) ([c2d0a73](https://github.com/pelotech/jw-gws-sync/commit/c2d0a7344e6bc2c1c310af5b0cbb2d687062b108))

## [0.3.0](https://github.com/pelotech/jw-gws-sync/compare/v0.2.0...v0.3.0) (2026-12-11)


### Features

* one admin page with sync stats, log and basic auth ([#15](https://github.com/pelotech/jw-gws-sync/issues/15)) ([d1d9613](https://github.com/pelotech/jw-gws-sync/commit/d1d96136369720ab7acbc670d7a092a4e8bc08cd))
* **sync:** set the Google recovery email from the Justworks personal email ([#12](https://github.com/pelotech/jw-gws-sync/issues/12)) ([da596a3](https://github.com/pelotech/jw-gws-sync/commit/da596a3b94f1eb08f72915394c7092f4d52c98ca))
* webapp-mode Justworks client (temporary bridge) ([#2](https://github.com/pelotech/jw-gws-sync/issues/2)) ([cd07385](https://github.com/pelotech/jw-gws-sync/commit/cd073852c632bbb09b6accf02a3d34478a6feee5))
* **webapp:** sign in to Justworks automatically (username, password, MFA) ([#14](https://github.com/pelotech/jw-gws-sync/issues/14)) ([ee2cedc](https://github.com/pelotech/jw-gws-sync/commit/ee2cedcac0503e993db0d31ff3c86756df617154))


### Bug Fixes

* **deps:** upgrade zod to v4 ([#6](https://github.com/pelotech/jw-gws-sync/issues/6)) ([f48b938](https://github.com/pelotech/jw-gws-sync/commit/f48b938a02b8f14d963b71a1fa72cb3f8de82322))
* dry run by default, set DRY_RUN=false to write; Google client refuses writes in a dry run ([#13](https://github.com/pelotech/jw-gws-sync/issues/13)) ([517b36b](https://github.com/pelotech/jw-gws-sync/commit/517b36b968d671995b97dfc06977a500fdb17e7c))
* port runtime from Deno to Node ([#5](https://github.com/pelotech/jw-gws-sync/issues/5)) ([24dc909](https://github.com/pelotech/jw-gws-sync/commit/24dc909c73146ed5bd91ad59c1751279c6008a67))
* post-port review fixes, Justfile and distroless image ([#8](https://github.com/pelotech/jw-gws-sync/issues/8)) ([dcc5a40](https://github.com/pelotech/jw-gws-sync/commit/dcc5a403386938701c87d99d980452e34684fdeb))
* review findings — sync correctness, server, chart hardening, CI supply chain, docs ([#9](https://github.com/pelotech/jw-gws-sync/issues/9)) ([b07f7d7](https://github.com/pelotech/jw-gws-sync/commit/b07f7d70eace70140a81108c7ad3e58f3aa3e603))
* **sync:** keep phones, organizations and external IDs the sync doesn't own ([#10](https://github.com/pelotech/jw-gws-sync/issues/10)) ([638de36](https://github.com/pelotech/jw-gws-sync/commit/638de367b4f7387fae1bb32033d7b4407ab9548f))


### Chores

* add nix dev shell, prek hooks and renovate ([#4](https://github.com/pelotech/jw-gws-sync/issues/4)) ([66ebf0a](https://github.com/pelotech/jw-gws-sync/commit/66ebf0afc7e2596c95466bfc701c639bdef6fb8a))
* **apm:** add project agent packs ([#7](https://github.com/pelotech/jw-gws-sync/issues/7)) ([5e9cf8d](https://github.com/pelotech/jw-gws-sync/commit/5e9cf8d2dcd94ad733ebbfc3e3a748c16cf0c3a9))

## [0.2.0](https://github.com/pelotech/jw-gws-sync/compare/v0.1.0...v0.2.0) (2026-04-20)


### Features

* add core sync logic — email resolution, diff engine, groups, and orchestrator (Phase 4) ([8b59e50](https://github.com/pelotech/jw-gws-sync/commit/8b59e50ebd197fe1a02d584edbc71e00518b28a7))
* add Dockerfile and Helm chart for deployment (Phase 6) ([16856f3](https://github.com/pelotech/jw-gws-sync/commit/16856f3f9de8459ce2112d657f121df3f40ffab2))
* add Justworks and Google Workspace API clients (Phase 3) ([7994861](https://github.com/pelotech/jw-gws-sync/commit/7994861fa85a0c89c6b3ac10cca97d6a78febbe6))
* add OAuth token management and admin page (Phase 2) ([53de0e0](https://github.com/pelotech/jw-gws-sync/commit/53de0e02950d7a37dbe774b4f88c6b503e9f842e))
* add Phase 1 foundation for Justworks-Google Workspace sync ([28904df](https://github.com/pelotech/jw-gws-sync/commit/28904dfea0ca9bea6a27bd874122f496fde918cd))
* add webhook handling, scheduling, and wire up main entrypoint (Phase 5) ([57a6edf](https://github.com/pelotech/jw-gws-sync/commit/57a6edf9eda306cd16e0cdd4b9a0b21abf4184e5))


### Bug Fixes

* add error handling to signal listeners and scheduler immediate sync ([125503b](https://github.com/pelotech/jw-gws-sync/commit/125503bf528f466bcab4f67a32c0a6b5c20c2a3f))
* add missing externalIds and relations to UpdateUserPayload ([31019fe](https://github.com/pelotech/jw-gws-sync/commit/31019fee13ffd6af68270b2f93fa4c1934d0d3c7))
* correct Google Directory API spec compliance in types ([9aee915](https://github.com/pelotech/jw-gws-sync/commit/9aee915b738f0a5f5cdef2adf76131c85ae10887))
* **docker:** pin base image to denoland/deno:2.1.4 ([5e5b8d0](https://github.com/pelotech/jw-gws-sync/commit/5e5b8d0fb9ebd7e0f554cc1ec9c008b58a4213c6))
* harden OAuth state management, disconnect endpoint, and token file permissions ([1965c36](https://github.com/pelotech/jw-gws-sync/commit/1965c36c60c4a89bc3ea8cd96e0d3e11fcc45b84))
* remove forced exit and add NaN validation for numeric config values ([3f2f2ba](https://github.com/pelotech/jw-gws-sync/commit/3f2f2ba0ababd78f9c188d65ed1c648a84e0cf85))
* **tests:** cast payload to BufferSource for TS 5.7+ compatibility ([57e4111](https://github.com/pelotech/jw-gws-sync/commit/57e4111b4d4fa69d7cc0432de63ad059ff4455b6))
* Use config-derived token URL and re-acquire token on retry ([2fa6b1d](https://github.com/pelotech/jw-gws-sync/commit/2fa6b1dbdd20c7b9e6723d786d99485742e08aed))
* **webhooks:** cast payload to BufferSource for TS 5.7+ compatibility ([dd51dbd](https://github.com/pelotech/jw-gws-sync/commit/dd51dbd4a7c0f06c6238c7e755c627ad58deb96e))


### Refactors

* replace manual env validation with Zod schema ([608fbb2](https://github.com/pelotech/jw-gws-sync/commit/608fbb27f91d640233828714e172536a45f46a7f))


### Chores

* add additional release please sections ([d39fe1c](https://github.com/pelotech/jw-gws-sync/commit/d39fe1c938e35efb7f3f2cbceec605cea677683b))
* add release-please and GHCR publish pipeline ([d76f031](https://github.com/pelotech/jw-gws-sync/commit/d76f031ab2adf0a81d4a2b07e637975a307badd3))
* apply deno fmt to existing source and test files ([96034f8](https://github.com/pelotech/jw-gws-sync/commit/96034f8e3b2d5eaabc8a7c909cd7ebf44a747fd4))
* **fmt:** exclude CHANGELOG.md from deno fmt ([35f5090](https://github.com/pelotech/jw-gws-sync/commit/35f50902baf180730068441f72095d04e2fd899f))
* rename project to jw-gws-sync ([4e26552](https://github.com/pelotech/jw-gws-sync/commit/4e265524778a756aed54c589e18d7f08bb727fb1))
* **webhooks:** apply deno fmt to verify.ts ([2a7b09f](https://github.com/pelotech/jw-gws-sync/commit/2a7b09f2a9f7694a7570e2f34eeca7e79efe140b))


### Docs

* add README and deployment/configuration/operations guides ([0e790ab](https://github.com/pelotech/jw-gws-sync/commit/0e790ab2c65d278f2145ef2ba9bb4b5d71257c05))
* add roadmap with multi-tenancy direction ([5555dcc](https://github.com/pelotech/jw-gws-sync/commit/5555dcc1f647fa0e48369217037f24093e9337df))
