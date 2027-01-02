# Changelog

## [0.6.0](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.5.0...rumik-cli-v0.6.0) (2027-01-02)


### Features

* **agents:** read and set an issue's linked documents ([#507](https://github.com/niway-dev/rumik-workspace/issues/507)) ([5929a6e](https://github.com/niway-dev/rumik-workspace/commit/5929a6e98b1bf2e4bdc8d7e468111233ae190665))
* **cli:** list and create projects, and stop agents from dropping one ([#505](https://github.com/niway-dev/rumik-workspace/issues/505)) ([645a197](https://github.com/niway-dev/rumik-workspace/commit/645a197ef980f2a43240c3c3256de14416d68615))

## [0.5.0](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.4.0...rumik-cli-v0.5.0) (2027-01-01)


### Features

* **cli:** send only to a named workspace ([#486](https://github.com/niway-dev/rumik-workspace/issues/486)) ([90970f8](https://github.com/niway-dev/rumik-workspace/commit/90970f8621561efae3cbf98058e75d2749f9485f))
* **cli:** teach agents to name the workspace ([#488](https://github.com/niway-dev/rumik-workspace/issues/488)) ([df15071](https://github.com/niway-dev/rumik-workspace/commit/df150712518b38b389ec80ac714706d95b10a93f))

## [0.4.0](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.3.1...rumik-cli-v0.4.0) (2027-01-01)


### Features

* **cli:** tell the user when a newer rumik-cli is out ([#479](https://github.com/niway-dev/rumik-workspace/issues/479)) ([2c1ae1c](https://github.com/niway-dev/rumik-workspace/commit/2c1ae1c90933da9a15dac7f1a5aa9a12f48602be))


### Documentation

* **cli:** teach the rumik skill to find context and write issues and comments ([#478](https://github.com/niway-dev/rumik-workspace/issues/478)) ([dc9f617](https://github.com/niway-dev/rumik-workspace/commit/dc9f617ffb416a49ee2cfe36786997368f4b4e37))

## [0.3.1](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.3.0...rumik-cli-v0.3.1) (2027-01-01)


### Bug Fixes

* **deps:** restore the versions that build and bump the minor-and-patch group ([#462](https://github.com/niway-dev/rumik-workspace/issues/462)) ([b465291](https://github.com/niway-dev/rumik-workspace/commit/b4652914e55912f53320f5ade10baf68c6a9d25f))

## [0.3.0](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.2.0...rumik-cli-v0.3.0) (2027-01-01)


### Features

* **cli:** default key-only login to Rumik Cloud ([#413](https://github.com/niway-dev/rumik-workspace/issues/413)) ([6af5c90](https://github.com/niway-dev/rumik-workspace/commit/6af5c9048355168d6aa04479f577122eef7823cc))
* **cli:** issues start and issues next --start print the issue and its comments ([#429](https://github.com/niway-dev/rumik-workspace/issues/429)) ([ceea07d](https://github.com/niway-dev/rumik-workspace/commit/ceea07dda31ee393848b89d39595cfe2bee6f4f2))
* **cli:** link a repository to its team and finish an issue in one command ([#430](https://github.com/niway-dev/rumik-workspace/issues/430)) ([f729a20](https://github.com/niway-dev/rumik-workspace/commit/f729a20ae1495c7bd8af73cfee49ea4cf687c930))
* **cli:** take the next queued issue with issues next ([#428](https://github.com/niway-dev/rumik-workspace/issues/428)) ([e8735fe](https://github.com/niway-dev/rumik-workspace/commit/e8735fefc817ef57dac33b13a816e4c3279889a9))
* **workflow:** set up a team's statuses and GitHub rules from the CLI ([#426](https://github.com/niway-dev/rumik-workspace/issues/426)) ([41c998e](https://github.com/niway-dev/rumik-workspace/commit/41c998e2821ae289ebd6e4ba676d631c9c5f82d6))

## [0.2.0](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.1.1...rumik-cli-v0.2.0) (2026-12-27)


### Features

* **docs:** publish mode on the server and for agents ([#347](https://github.com/niway-dev/rumik-workspace/issues/347)) ([e8667fa](https://github.com/niway-dev/rumik-workspace/commit/e8667fa58210a81e064b9a530f25a554a18eb493))


### Bug Fixes

* **cli,mcp,importer,metering:** harden pagination, timeouts, bundle guard and dry_run validation ([#308](https://github.com/niway-dev/rumik-workspace/issues/308)) ([8731edb](https://github.com/niway-dev/rumik-workspace/commit/8731edbb09290a57c3e3fad6feffa93308b7324b))
* **cli:** never mix credential sources, and keep repeated title changes ([#327](https://github.com/niway-dev/rumik-workspace/issues/327)) ([fa8c878](https://github.com/niway-dev/rumik-workspace/commit/fa8c8782ff71e061c4314ee2be3b7e06e09d92f3))
* **docs:** return live-merge content and preserve merged body in CLI docs push ([#305](https://github.com/niway-dev/rumik-workspace/issues/305)) ([948933b](https://github.com/niway-dev/rumik-workspace/commit/948933b98d16d52a4c07a4892daf4d133f720ef4))
* **npm:** ship built exports in rumik-cli and rumik-mcp and harden publishing ([#309](https://github.com/niway-dev/rumik-workspace/issues/309)) ([38e3a1f](https://github.com/niway-dev/rumik-workspace/commit/38e3a1f7cf9051457674add494ee78aeece36fe5))

## [0.1.1](https://github.com/niway-dev/rumik-workspace/compare/rumik-cli-v0.1.0...rumik-cli-v0.1.1) (2026-12-17)


### Bug Fixes

* **cli:** automate rumik-cli and rumik-mcp npm releases with release-please ([#189](https://github.com/niway-dev/rumik-workspace/issues/189)) ([c3ee9ec](https://github.com/niway-dev/rumik-workspace/commit/c3ee9ec4ab4e1ad270c8aff2109472d89c5898d2))


### Documentation

* **cli:** add npm READMEs, polish metadata, and bump to 0.1.1 ([#188](https://github.com/niway-dev/rumik-workspace/issues/188)) ([01e3442](https://github.com/niway-dev/rumik-workspace/commit/01e3442d0e560f193f0f8fdb7122b40f57c8a0c0))
