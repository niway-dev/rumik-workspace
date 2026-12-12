# Changelog

## 1.0.0 (2026-12-12)


### Features

* add branch name copy action and the issue-reference parser ([#36](https://github.com/niway-dev/rumik-workspace/issues/36)) ([5d254bb](https://github.com/niway-dev/rumik-workspace/commit/5d254bb876b78b41b2706cd413c398010ab703bc))
* **auth:** require a verified email to sign in, with auth hosted in Convex instead of Postgres ([#8](https://github.com/niway-dev/rumik-workspace/issues/8)) ([1adb8eb](https://github.com/niway-dev/rumik-workspace/commit/1adb8eb92956585d82732e5fe74cd2315e56b71a))
* **convex:** add private drafts as changesets published all or nothing ([#25](https://github.com/niway-dev/rumik-workspace/issues/25)) ([9c53c13](https://github.com/niway-dev/rumik-workspace/commit/9c53c13839e65d12c04b3b1264a93e957d474fa6))
* **convex:** add statuses, labels, projects and issues with workspace-wide keys ([#24](https://github.com/niway-dev/rumik-workspace/issues/24)) ([68da907](https://github.com/niway-dev/rumik-workspace/commit/68da907bea88d088579d78b1f067bb8bb221b1ca))
* **convex:** add the scoped feed on the server ([#27](https://github.com/niway-dev/rumik-workspace/issues/27)) ([c40cc7c](https://github.com/niway-dev/rumik-workspace/commit/c40cc7c49e70ffd53992f9daace0411ec7e2343a))
* **convex:** guard every read and write behind the scoped schema and policy ([#17](https://github.com/niway-dev/rumik-workspace/issues/17)) ([0968d4f](https://github.com/niway-dev/rumik-workspace/commit/0968d4f68c92fcdbbb0de00c7f6439d384b0b575))
* **convex:** invite members by email token and let members ask to join a team ([#21](https://github.com/niway-dev/rumik-workspace/issues/21)) ([4e7d5e3](https://github.com/niway-dev/rumik-workspace/commit/4e7d5e3349c44bf0c0f4f78d8017dc04e9a1c4f6))
* **convex:** let members create workspaces and teams, with owner-protecting roles ([#20](https://github.com/niway-dev/rumik-workspace/issues/20)) ([a66fd3e](https://github.com/niway-dev/rumik-workspace/commit/a66fd3e0ea00672ab2e07b745d98a1deb80e8940))
* **convex:** move an issue between teams ([#37](https://github.com/niway-dev/rumik-workspace/issues/37)) ([d929c14](https://github.com/niway-dev/rumik-workspace/commit/d929c14e9fc4b199630dc32d64d5a3bffe4ce212))
* **desktop:** add the per-profile SQLite replica and TauriLocalStore ([#31](https://github.com/niway-dev/rumik-workspace/issues/31)) ([22ce6a6](https://github.com/niway-dev/rumik-workspace/commit/22ce6a650560a880168980a733880b059bb25819))
* **desktop:** create issues and review rejected changes (parity 2/5) ([#41](https://github.com/niway-dev/rumik-workspace/issues/41)) ([d20605e](https://github.com/niway-dev/rumik-workspace/commit/d20605ea534a1571ebefb054cf08fb5373ab2a6b))
* **desktop:** edit the issue description on the desktop (NIW2-958, 3/4) ([#44](https://github.com/niway-dev/rumik-workspace/issues/44)) ([e54d13b](https://github.com/niway-dev/rumik-workspace/commit/e54d13b7f54896423c0fe39126e6f35edae0a04e))
* **desktop:** keep private drafts on the desktop (NIW2-958, 4/4) ([#46](https://github.com/niway-dev/rumik-workspace/issues/46)) ([a7b1aa3](https://github.com/niway-dev/rumik-workspace/commit/a7b1aa304ae3908223b5414545bb06a28518d311))
* **desktop:** sign in with Better Auth and sync the replica ([#32](https://github.com/niway-dev/rumik-workspace/issues/32)) ([810e906](https://github.com/niway-dev/rumik-workspace/commit/810e906f6bd21c63a7e004a5d5a800dea84c6053))
* **desktop:** the v5 issue screen over the local replica ([#33](https://github.com/niway-dev/rumik-workspace/issues/33)) ([c911c53](https://github.com/niway-dev/rumik-workspace/commit/c911c53872a90315a268282b0c973ed6146bc9ca))
* **domain:** share one definition of ids, scope keys and operations across server and clients ([#7](https://github.com/niway-dev/rumik-workspace/issues/7)) ([bf84c2a](https://github.com/niway-dev/rumik-workspace/commit/bf84c2a9b0f03ba17a35047b0b156b3af57455aa))
* **markdown:** classify mirrored file edits so no edit is lost and no document deleted ([#14](https://github.com/niway-dev/rumik-workspace/issues/14)) ([7657efc](https://github.com/niway-dev/rumik-workspace/commit/7657efcdfbe563ca85fb5b48d6f8d084c5b49f16))
* **markdown:** prove documents survive editor to Markdown and back, and import fails loudly ([#13](https://github.com/niway-dev/rumik-workspace/issues/13)) ([abbd586](https://github.com/niway-dev/rumik-workspace/commit/abbd58639d8150535117f12ce277f5473b9255bc))
* **sync:** add issue bodies and comments with pointers on the feed ([#29](https://github.com/niway-dev/rumik-workspace/issues/29)) ([0f2dd95](https://github.com/niway-dev/rumik-workspace/commit/0f2dd95c2ef95205b4fdcf5e6ef4b44b2b178f8f))
* **sync:** add the sync engine, its store and transport ports and the adapters ([#28](https://github.com/niway-dev/rumik-workspace/issues/28)) ([4c27a2a](https://github.com/niway-dev/rumik-workspace/commit/4c27a2aab37368b70f37d5c5c139e165852cfe91))
* **sync:** re-bootstrap a scope when a build syncs more tables ([#38](https://github.com/niway-dev/rumik-workspace/issues/38)) ([3257b87](https://github.com/niway-dev/rumik-workspace/commit/3257b8739214fe4752c50aa59b817490f1a472a2))
* **web:** add issue board, list, peek and private drafts screens ([#26](https://github.com/niway-dev/rumik-workspace/issues/26)) ([f753516](https://github.com/niway-dev/rumik-workspace/commit/f7535166900987b85708fbe714d8e878ac2f0a89))
* **web:** add Layer 2 screens for onboarding, workspaces, teams, members and invitations ([#22](https://github.com/niway-dev/rumik-workspace/issues/22)) ([92a79ca](https://github.com/niway-dev/rumik-workspace/commit/92a79cab6cfe020c10672ac0e5309aeaea31e80c))
* **web:** keep queued changes across a reload with an IndexedDB outbox ([#45](https://github.com/niway-dev/rumik-workspace/issues/45)) ([cd22358](https://github.com/niway-dev/rumik-workspace/commit/cd223587b696bb6033101f015ace18da023dae6b))
* **web:** read and write team issues through the sync engine ([#30](https://github.com/niway-dev/rumik-workspace/issues/30)) ([ac29deb](https://github.com/niway-dev/rumik-workspace/commit/ac29deb10afcd45652e319fa84b895b7802b3d60))
* **web:** v5 design tokens, six shell components and a signed-in sidebar shell ([#11](https://github.com/niway-dev/rumik-workspace/issues/11)) ([b4f97de](https://github.com/niway-dev/rumik-workspace/commit/b4f97de37f6d9e1687d4d26e7c4250d2ceff58f6))


### Bug Fixes

* **release:** serve the web app on rumik.dev and give the desktop updater its own feed ([#39](https://github.com/niway-dev/rumik-workspace/issues/39)) ([39b2309](https://github.com/niway-dev/rumik-workspace/commit/39b2309255fd43f8bdfe3610876beedb556d3fa0))
