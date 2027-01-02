# Changelog

All notable changes to Cecilia are documented in this file.

## [v0.31.0] - 2027-01-02

### Features

- Implement ptt waveform parsing ([64ae08e](https://github.com/Wesley-Young/Cecilia/commit/64ae08e95c78f213f825d4339d73f45767f5466c))
- Implement group announcement C/U/D ([4706ea2](https://github.com/Wesley-Young/Cecilia/commit/4706ea20534a82aa793ab58169fe5f68f2737c0f))
- Support sending videos ([41be53d](https://github.com/Wesley-Young/Cecilia/commit/41be53d5e6cf12f635ad6a61f9c3ee95ed985a2e))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.30.2...v0.31.0

## [v0.30.2] - 2027-01-01

### Features

- Implement inline keyboard parsing ([2c1f196](https://github.com/Wesley-Young/Cecilia/commit/2c1f19699853645caec1b82a70ac3dbe3ec0b63d))
- Add unified dual-process plugin build orchestrator and CLI ([b92651a](https://github.com/Wesley-Young/Cecilia/commit/b92651a91dd3260eb5268122ede810651341f56a))
- Implement type-safe RPC contract for plugins ([e655269](https://github.com/Wesley-Young/Cecilia/commit/e655269781fec4100ad14c5ae2db13605b78cbec))
- Add snapshot plugin APIs and compact selection action bar ([1bda924](https://github.com/Wesley-Young/Cecilia/commit/1bda9248204206b5ef05708cc2ba05200b22306e))

### Improvements & Refactors

- Make unread badge foreground color always white ([ecf9238](https://github.com/Wesley-Young/Cecilia/commit/ecf9238ba3d297cd315ae9e0b2be18c3e5a9a1e3))

### Other Changes

- Change avatar cache policy to Stale-While-Revalidate ([a3e8841](https://github.com/Wesley-Young/Cecilia/commit/a3e884163ce8182ad1f7421788cdd465664f0a59))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.30.1...v0.30.2

## [v0.30.1] - 2027-01-01

### Features

- Add macOS font style option (Cecilia / native) and semantic font-item weight ([8d422a3](https://github.com/Wesley-Young/Cecilia/commit/8d422a3f68582c33eac8b1f81288168a8e407dd5))

### Performance

- Optimize Cecilia cold startup ([4604541](https://github.com/Wesley-Young/Cecilia/commit/46045411656d70e607cdc9dfee49c3f04010e311))

### Improvements & Refactors

- Clean redundant type declarations, marks and exports ([c6f66e5](https://github.com/Wesley-Young/Cecilia/commit/c6f66e5c699dae685f43ee60ffe0372fea8d2452))

### Other Changes

- Fallback to friend remark (configurable) when group member card is unset ([76d4481](https://github.com/Wesley-Young/Cecilia/commit/76d44813532ce36235fdfbee850240d68be7b2b3))
- Adjust bundled plugin category ([ef7f15a](https://github.com/Wesley-Young/Cecilia/commit/ef7f15aa8ead8938bbcc7aa80e637721f6bc948b))
- Rewrite most raw `sql` calls into Kysely DSL ([f4b48ae](https://github.com/Wesley-Young/Cecilia/commit/f4b48ae201c3c4690cd875cf712781d59fceb66d))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.30.0...v0.30.1

## [v0.30.0] - 2027-01-01

### Features

- Add local message count and per-peer count plugin APIs ([f654b3d](https://github.com/Wesley-Young/Cecilia/commit/f654b3d70a3fa0f65a8ac5244c011dc8e3abfd0c))
- Add transition to component selections ([7f50056](https://github.com/Wesley-Young/Cecilia/commit/7f50056d77cb2e2c2c24c1e2d392251f582e58f3))
- Add voice codec and record read contracts to Plugin SDK ([f23619a](https://github.com/Wesley-Young/Cecilia/commit/f23619a9dfec3eb5c8523e447bfe48248c2b6755))
- Support sending voice from microphone ([44e0572](https://github.com/Wesley-Young/Cecilia/commit/44e0572bd00be3d0ab957a052ceb595949bbe3b5))
- Allow unversioned plugin zip output and match it in GitHub updater ([3d6fafd](https://github.com/Wesley-Young/Cecilia/commit/3d6fafd9c4b4b64f66a2dd05c88499ab4ac577d2))

### Bug Fixes

- Fix Qzone video duration and play Qzone and group album videos in VideoViewer ([5cba478](https://github.com/Wesley-Young/Cecilia/commit/5cba478de3acf2d06a11c626a5ba427d7a73fd0e))

### Other Changes

- Split renderer extension host into state, context, and lifecycle modules ([90954a5](https://github.com/Wesley-Young/Cecilia/commit/90954a52379490ed715cd84320f6a09d6f4d1a77))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.29.4...v0.30.0

## [v0.29.4] - 2026-12-31

### Features

- Add local message scan, cached group members, user profile, and avatar plugin APIs ([90336af](https://github.com/Wesley-Young/Cecilia/commit/90336af55d11e42e16b2bbe464a69903c74dc7f5))
- Add contact grouping read & write API for plugins ([e6d44e0](https://github.com/Wesley-Young/Cecilia/commit/e6d44e0b688c562990a41033ccb0016d05b2faab))

### Bug Fixes

- Fix NTQQ reaction decoding and preserve expired historical reactions ([fb6c958](https://github.com/Wesley-Young/Cecilia/commit/fb6c958f9214783aa1e89afedf7b8ecd36a44cc0))

### Improvements & Refactors

- Make chat action bar buttons configurable ([8ff8225](https://github.com/Wesley-Young/Cecilia/commit/8ff82259d67e288161259915efcdc287822d0e35))
- Remove the logic of prefilling reply upon opening preview modal ([2d3e296](https://github.com/Wesley-Young/Cecilia/commit/2d3e2961f471634c6dfad7bc53ac154f9196102a))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.29.3...v0.29.4

## [v0.29.3] - 2026-12-31

### Features

- Add host-owned message preview modal with native reply composer ([c03fd18](https://github.com/Wesley-Young/Cecilia/commit/c03fd18b4028eb52a385190a72f3e015b33eaf01))
- Add OTA update entry on remote mismatch and unified input context menu ([#61](https://github.com/Wesley-Young/Cecilia/issues/61)) ([9584b3b](https://github.com/Wesley-Young/Cecilia/commit/9584b3b4472d8d4a72adcbbc2d8a3b4a915ad753))

### Other Changes

- Preserve text selection when opening context menu ([d857e5b](https://github.com/Wesley-Young/Cecilia/commit/d857e5b4c320ee50e502ada59414056668ecc7ab))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.29.2...v0.29.3

## [v0.29.2] - 2026-12-30

### Improvements & Refactors

- Move message searching into worker threads ([d3a2a46](https://github.com/Wesley-Young/Cecilia/commit/d3a2a4657ed9524e87cb50f500a2616d8db56332))
- Simplify external plugin rows and permission summary ([653629b](https://github.com/Wesley-Young/Cecilia/commit/653629b8875bf77921d086a47d6e602059a23d3f))

### Other Changes

- Bump core to rc.112, fixing collection fetching ([e73de09](https://github.com/Wesley-Young/Cecilia/commit/e73de093c18431e326ce19cf64b666a60822258b))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.29.1...v0.29.2

## [v0.29.1] - 2026-12-30

### Features

- Show monochrome logo for plugins ([03a5a83](https://github.com/Wesley-Young/Cecilia/commit/03a5a83bbe0a02bea0aa7051ce8c3ae751a5c42e))
- Add getForwardedMessages into plugin API ([e3f3630](https://github.com/Wesley-Young/Cecilia/commit/e3f36307fbedf2ce2652d78e8b49754d35dd5b8c))
- Add protocol part to plugin dev skill ([50e341b](https://github.com/Wesley-Young/Cecilia/commit/50e341b60e3b48f5452a61b94d5cb943a30b6908))

### Other Changes

- Mount plugin config to secondary setting section rather than popups ([86fc9cb](https://github.com/Wesley-Young/Cecilia/commit/86fc9cb75de9139610910beb563e2d9b174ecf51))
- Store recent commands in local storage ([bee2fc0](https://github.com/Wesley-Young/Cecilia/commit/bee2fc0419bbc7befa7eec7a1e0dedd5220d6409))
- Stream oversized chat videos via Range passthrough without blocking preview ([e09a486](https://github.com/Wesley-Young/Cecilia/commit/e09a486214710b6ca25c8654858269b6bb54e5da))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.29.0...v0.29.1

## [v0.29.0] - 2026-12-30

### Features

- Implement packet API for plugins ([c1bbca3](https://github.com/Wesley-Young/Cecilia/commit/c1bbca35fedd0a106f76caae48f9e02b0051a513))

### Performance

- Optimize forward target keyboard interaction ([029bcac](https://github.com/Wesley-Young/Cecilia/commit/029bcacad46b250c4799646491985f915cc984d6))

### Improvements & Refactors

- Move group essence msg, files, album entrance to chat top bar ([f46bcc0](https://github.com/Wesley-Young/Cecilia/commit/f46bcc01a4169ca53125707b03620cf3a0d489ed))

### Other Changes

- Stream uncached chat videos progressively while caching ([ba1899b](https://github.com/Wesley-Young/Cecilia/commit/ba1899bc7f501f9866325f590cfe01269f2e4aa7))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.28.1...v0.29.0

## [v0.28.1] - 2026-12-29

### Features

- Expose react-dom from plugin SDK ([7fe49e6](https://github.com/Wesley-Young/Cecilia/commit/7fe49e6fdddd7da283b26df060bca06d1d15e1c0))
- Support installing plugins from GitHub repositories ([af1d4e2](https://github.com/Wesley-Young/Cecilia/commit/af1d4e2237244f07e64d0b72315f29967d2be77b))

### Bug Fixes

- Fix redirected fetchs ([bd31425](https://github.com/Wesley-Young/Cecilia/commit/bd31425624025cd7e655eb82632475508081b74a))
- Fix unexpected end of JSON input on certain tRPC procedures ([4ffe417](https://github.com/Wesley-Young/Cecilia/commit/4ffe4176282e005073b65e1a61a818a573d0b19b))

### Improvements & Refactors

- Move example plugins to external repositories ([02c33de](https://github.com/Wesley-Young/Cecilia/commit/02c33de3041e1311bb5ab13779a83630531196a6))

### Other Changes

- Bump core to rc.111, fixing proto issues ([607efa3](https://github.com/Wesley-Young/Cecilia/commit/607efa320581c07b8e023a7f6a7013eff47f8e70))
- Fixed the badge font clipped on Windows ([#58](https://github.com/Wesley-Young/Cecilia/issues/58)) ([72a09ab](https://github.com/Wesley-Young/Cecilia/commit/72a09abe1b000ca3b4f643a8afe919f2496cd1c4))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.28.0...v0.28.1

## [v0.28.0] - 2026-12-29

### Features

- Show group level title popup when clicking member badge ([ac57062](https://github.com/Wesley-Young/Cecilia/commit/ac570627694928462851858a53f9b52333cc6180))

### Bug Fixes

- Fix oversized skeleton in contact detail view ([572b435](https://github.com/Wesley-Young/Cecilia/commit/572b435bc9b3d783598296f6e5c2bbcb4a9879ec))
- Fix video playback in forwarded messages and extension overlays ([ba54092](https://github.com/Wesley-Young/Cecilia/commit/ba54092ef4b11083048f673c40f63e291a368b56))

### Improvements & Refactors

- Use group member level info to determine badge content ([7e784f3](https://github.com/Wesley-Young/Cecilia/commit/7e784f3b3db91f03e1b23cda34c70c45a3f1f88c))
- Refine mono logo ([4cb6b71](https://github.com/Wesley-Young/Cecilia/commit/4cb6b7108d0a7c31b6671d540c7cf897df8a8927))

### Other Changes

- Split mapper into multiple files ([51f6697](https://github.com/Wesley-Young/Cecilia/commit/51f6697924a9ce9366cb5e99af68c212be1096c4))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.27.3...v0.28.0

## [v0.27.3] - 2026-12-29

### Features

- Expose message bubble UI components in plugin SDK and reuse in ForwardViewer ([7b50342](https://github.com/Wesley-Young/Cecilia/commit/7b50342bb884c45cff34b4b508073cf3da409ac5))

### Bug Fixes

- Fix and ignore some window error ([96b9732](https://github.com/Wesley-Young/Cecilia/commit/96b9732249c1ad44e912c0b4a85a2ecc711e061b))

### Other Changes

- Slim down plugin dev skill and document skills convention in AGENTS.md ([64b2367](https://github.com/Wesley-Young/Cecilia/commit/64b23672a77446ae2e29e65e94b33782b17f5332))
- Merge faces fetched on demand into catalog ([e84d030](https://github.com/Wesley-Young/Cecilia/commit/e84d0300fac2376d6cfdc317cecc885136a1ef1c))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.27.2...v0.27.3

## [v0.27.2] - 2026-12-28

### Features

- Implement notice receiving ([47301e3](https://github.com/Wesley-Young/Cecilia/commit/47301e35f65b40b56ac4dc71e7872820a3442027))
- Implement telemetry client ([4ca016b](https://github.com/Wesley-Young/Cecilia/commit/4ca016b26a86e5d9e619538d4fb6a625eed3db70))
- Add a manual reconnect that resets the retry backoff ([#53](https://github.com/Wesley-Young/Cecilia/issues/53)) ([f8c3c32](https://github.com/Wesley-Young/Cecilia/commit/f8c3c327ef008e91f106c924ab8ba0464834e631))

### Bug Fixes

- Fix fetching face on demand, and refresh face catalog when required ([6f381cd](https://github.com/Wesley-Young/Cecilia/commit/6f381cdc3b0b9a1bc4b3e287b31a12ddfe7df232))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.27.1...v0.27.2

## [v0.27.1] - 2026-12-28

### Features

- Implement QR scan plugin and ctx media API ([afa3969](https://github.com/Wesley-Young/Cecilia/commit/afa3969dd96b73494f386407f241d14d257aed90))
- Support native OS file drag for chat pictures ([f00b216](https://github.com/Wesley-Young/Cecilia/commit/f00b21623fe9d9aa78ccce0ebb29c5239897a0be))
- Support cancelling download ([bef5769](https://github.com/Wesley-Young/Cecilia/commit/bef576913917c23a685a98f3fb93f0009f09fa2f))

### Bug Fixes

- Fix clipboard interaction with pictures ([ef37286](https://github.com/Wesley-Young/Cecilia/commit/ef372862bb16bd36149f6784ab4dc4e2faa914cf))
- Fix picture resolution in quoted message ([a44bc4f](https://github.com/Wesley-Young/Cecilia/commit/a44bc4f94dcbe1e928fd2fde57cdd9745a11aa2a))

### Improvements & Refactors

- Refactor video cache naming format to content hash based ([19b4184](https://github.com/Wesley-Young/Cecilia/commit/19b4184f0f7a6c7a8971c77dfce1e9650fa31fd9))

### Other Changes

- Restore missing faces in face picker ([6190497](https://github.com/Wesley-Young/Cecilia/commit/619049798abc4f8cf85b6170713b30e94f062be1))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.27.0...v0.27.1

## [v0.27.0] - 2026-12-28

### Features

- Introduce independent package for shared models ([fe2002d](https://github.com/Wesley-Young/Cecilia/commit/fe2002d7ce3a2d90cb575de4d329e613bd4750dc))

### Bug Fixes

- Fix dockerfile ([d98c0e2](https://github.com/Wesley-Young/Cecilia/commit/d98c0e21bb96a51da7d2afa12c627cecb263e524))
- Fix collections pane scrolling ([794e871](https://github.com/Wesley-Young/Cecilia/commit/794e871bb406231d3887ad3e96c163580110880d))

### Improvements & Refactors

- Move qzone and collections back to essential ([8db662e](https://github.com/Wesley-Young/Cecilia/commit/8db662eeba3bd24c0de5bcd1672e1b065c6c2b9c))
- Make builtin-non-essential plugins completely independent ([037c035](https://github.com/Wesley-Young/Cecilia/commit/037c0352e49e24eb2c8fa4bae31263cd3683426c))
- Refine descriptions about network proxy configuration ([2340806](https://github.com/Wesley-Young/Cecilia/commit/2340806bb7acbf1c7e6ce0f748ef54351b420706))

### Other Changes

- Bump core to rc.108, fixing voice trascription, long msg resolution, self-lock in receive loop ([5bd15d8](https://github.com/Wesley-Young/Cecilia/commit/5bd15d8133d69f19e05ff308b6f9f655ff631bcd))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.26.2...v0.27.0

## [v0.26.2] - 2026-12-28

### Features

- Add declarative update support for external plugins ([26dd200](https://github.com/Wesley-Young/Cecilia/commit/26dd20004dc3dd6eef38a1ad3c989dd9623948c4))

### Bug Fixes

- Fix H2 client infinite connection loop on unrecoverable failure ([e11c34d](https://github.com/Wesley-Young/Cecilia/commit/e11c34d24be7d6240c23c8b1eb1e8d6f61b9c884))
- Fix plugins dialog backdrop ([bca85bc](https://github.com/Wesley-Young/Cecilia/commit/bca85bce6c35bab18983d9cc7f8a2b191544efa6))
- Fix collapse motion ([26db76f](https://github.com/Wesley-Young/Cecilia/commit/26db76f5ff6509c4a40dbea56df7665cf1fc71e8))

### Improvements & Refactors

- Move release assets to self-host source and R2 ([b720b6e](https://github.com/Wesley-Young/Cecilia/commit/b720b6e130df991cdeb1d3e70323b6f923da25b8))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.26.1...v0.26.2

## [v0.26.1] - 2026-12-27

### Features

- Expose faces functionalities ([66c994d](https://github.com/Wesley-Young/Cecilia/commit/66c994d56c2e80427b2670e228a8712b3286694e))

### Bug Fixes

- Prevent NTQQ importing from poisoning shared cache ([#52](https://github.com/Wesley-Young/Cecilia/issues/52)) ([b3431d5](https://github.com/Wesley-Young/Cecilia/commit/b3431d502dcea88bf7b515a5ca15db7f5dfdb13d))
- Fix parsing legacy images ([14ebd23](https://github.com/Wesley-Young/Cecilia/commit/14ebd23fbeb682418c83973fba736fce0049e60c))

### Improvements & Refactors

- Move utility functions and constants into plugin SDK ([cebccde](https://github.com/Wesley-Young/Cecilia/commit/cebccde99b457247c559b5b3676fb755b144e2bc))
- Refine command pallete ([556e617](https://github.com/Wesley-Young/Cecilia/commit/556e6174158183c2db7c836a9bdb01e0171be1c3))
- Move face suggestion to bundled plugin ([bfdc2cb](https://github.com/Wesley-Young/Cecilia/commit/bfdc2cbe83dfa7767ca5b960855ca1cea4b372d9))
- Move plus one to builtin plugins ([743ba0d](https://github.com/Wesley-Young/Cecilia/commit/743ba0d64aa79fd8c8a493c6d537fd5375b55116))
- Move window title setting to bundled plugins ([36836bf](https://github.com/Wesley-Young/Cecilia/commit/36836bf24be5997e4b8fe792574b81f4985fec4b))
- Move qzone and collections completely to bundled plugins ([425ce79](https://github.com/Wesley-Young/Cecilia/commit/425ce7988a578121d509c9c38afae852cb4a08e2))

### Documentation

- Update plugin dev skill ([0dadf72](https://github.com/Wesley-Young/Cecilia/commit/0dadf72963ab17e94e8a4a85a5a36a8ab516f695))

### Other Changes

- Extend plugin SDK ability ([a93f32e](https://github.com/Wesley-Young/Cecilia/commit/a93f32ecd9aff4b0a1ea09a2f35b1f91d53be06b))
- Improve face picker display by introducing catalog ([180c60c](https://github.com/Wesley-Young/Cecilia/commit/180c60c831e9d9e07ca43b0c9625361278b71852))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.26.0...v0.26.1

## [v0.26.0] - 2026-12-27

### Features

- Implement message Protobuf viewing ([68da8c4](https://github.com/Wesley-Young/Cecilia/commit/68da8c4924db3cf66d4583ee0e29dfc0e019689c))
- Implement filtering history by sender ([88dbb39](https://github.com/Wesley-Young/Cecilia/commit/88dbb3965a9eb04e7bae89f660cec0dacf4c3599))
- Implement collection audio player ([b804b1c](https://github.com/Wesley-Young/Cecilia/commit/b804b1c3d90d595e24799ab3f39a4f3cceb1473b))
- Implement media uploading in collections ([81c0ddc](https://github.com/Wesley-Young/Cecilia/commit/81c0ddc542b2a1bcbe1ffa77e3a049826a2d50cc))
- Expose main-process chat, contacts, media, and domain event APIs to plugins ([5a81da1](https://github.com/Wesley-Young/Cecilia/commit/5a81da1c6e9fc97673ba1681fb1f0853b3c3b4d6))
- Add transport-agnostic core RPC bridge to AccountBackend ([80c9a85](https://github.com/Wesley-Young/Cecilia/commit/80c9a85c235a655b392b0ac7ab8df505f43e937a))
- Implement categorizing and date navigating in history search dialog ([a4a4326](https://github.com/Wesley-Young/Cecilia/commit/a4a43264b7c9828790f074f70f64fe708c9079dc))

### Bug Fixes

- Fix NTQQ import default HMAC algorithm and Windows directory matching ([#50](https://github.com/Wesley-Young/Cecilia/issues/50)) ([d430c37](https://github.com/Wesley-Young/Cecilia/commit/d430c3782c746df67fb82ab4d8d9edf10c48364f))

### Other Changes

- Close the open chat when entering or leaving a folder subpage ([#49](https://github.com/Wesley-Young/Cecilia/issues/49)) ([f326766](https://github.com/Wesley-Young/Cecilia/commit/f326766a7a5f8cd818f882905ab92a30733e987d))
- Enhance plugin NavView layouts, keepAlive, and cross-view workspace navigation ([2207832](https://github.com/Wesley-Young/Cecilia/commit/2207832ebde06098ebbec26b83b50c0cf0bf09e7))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.25.0...v0.26.0

## [v0.25.0] - 2026-12-26

### Features

- Implement original NTQQ chat history importing ([351c980](https://github.com/Wesley-Young/Cecilia/commit/351c98066b7e202d9e624aa97143b99a689f5716))

### Improvements & Refactors

- Move chat search to new dialog ([d4e5adc](https://github.com/Wesley-Young/Cecilia/commit/d4e5adcccdf9300406c2fa252dd8f99656a31aa1))

### Other Changes

- Bump Typeproto to 0.4.2 ([6ace3a7](https://github.com/Wesley-Young/Cecilia/commit/6ace3a7a36a59eaa29f92095960adac4cc7669d6))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.24.0...v0.25.0

## [v0.24.0] - 2026-12-26

### Features

- Implement dataline message sending ([0f7f95a](https://github.com/Wesley-Young/Cecilia/commit/0f7f95a2a1175fe3ff5c8f543325bf0e51403517))
- Implement more types of group notifications ([cd2051a](https://github.com/Wesley-Young/Cecilia/commit/cd2051a8ad671c772b85f4bc945a741e912f9cc0))
- Support customizing AppInfo ([82359c3](https://github.com/Wesley-Young/Cecilia/commit/82359c320670f9c18b4518b4a9629af76aab3f83))
- Support rkey caching and image download cancelling ([3e65ad0](https://github.com/Wesley-Young/Cecilia/commit/3e65ad068316e865cb73b7b30b97a1d29c1a5c97))

### Improvements & Refactors

- Refine forward viewer bubble display ([f7af2ee](https://github.com/Wesley-Young/Cecilia/commit/f7af2eeb445c9dc9bce5bb0650a9d8daca783e7c))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.23.1...v0.24.0

## [v0.23.1] - 2026-12-24

### Features

- Implement configurable mention-on-reply ([405372d](https://github.com/Wesley-Young/Cecilia/commit/405372df0388d37414f63c493991efd84435969e))
- Implement local group category management ([f53da76](https://github.com/Wesley-Young/Cecilia/commit/f53da7649809e66faaa55b2d40223d495a51afb6))

### Improvements & Refactors

- Make images within composer previewable ([8604886](https://github.com/Wesley-Young/Cecilia/commit/860488673a33ade9b3033e9854919855c4203c82))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.23.0...v0.23.1

## [v0.23.0] - 2026-12-24

### Features

- Implement group album viewing ([ad8c982](https://github.com/Wesley-Young/Cecilia/commit/ad8c982b70a760cb61922bcad97446931e6b8681))
- Implement dataline messages receiving ([5ae4cd6](https://github.com/Wesley-Young/Cecilia/commit/5ae4cd6fe7c850d239deb3f72f99674a3588006a))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.22.3...v0.23.0

## [v0.22.3] - 2026-12-23

### Features

- Show Qzone button on all user profile cards ([92c12b7](https://github.com/Wesley-Young/Cecilia/commit/92c12b7fdf4afa503279d5e2bbabbeebb786a505))

### Bug Fixes

- Fix unexpected recall timestamp ([42da912](https://github.com/Wesley-Young/Cecilia/commit/42da91213a149de1d6ac86b940c2da158b261e26))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.22.2...v0.22.3

## [v0.22.2] - 2026-12-21

### Bug Fixes

- Fix path detection of portable mode ([#47](https://github.com/Wesley-Young/Cecilia/issues/47)) ([1bbd102](https://github.com/Wesley-Young/Cecilia/commit/1bbd102b6dbbd03d10aac64d74d5348dd5146cc7))

### Other Changes

- Update preview picture ([ff16431](https://github.com/Wesley-Young/Cecilia/commit/ff1643118b8e5b32e88536b850d7d1b6a7b14835))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.22.1...v0.22.2

## [v0.22.1] - 2026-12-20

### Features

- Enable face suggestion to include present market faces ([0158178](https://github.com/Wesley-Young/Cecilia/commit/015817893c02aa36fefb62aa19fa74b281d6c3f1))
- Allow other files dragged into the conversation list to be accepted ([#46](https://github.com/Wesley-Young/Cecilia/issues/46)) ([61d3618](https://github.com/Wesley-Young/Cecilia/commit/61d3618ec6ac97b0055fe8aa58f839e1a63fec10))
- Implement portable mode by detecting the 'data' folder ([#45](https://github.com/Wesley-Young/Cecilia/issues/45)) ([9c88da4](https://github.com/Wesley-Young/Cecilia/commit/9c88da4c9b5052ccc9a98414b9a02ab92ca778ad))

### Bug Fixes

- Fix custom face suggest select border ([40af5fa](https://github.com/Wesley-Young/Cecilia/commit/40af5fa189e798d44de9c5c595b37ab708341b31))

### Improvements & Refactors

- Make custom face suggestion disabled by default ([aaabb1a](https://github.com/Wesley-Young/Cecilia/commit/aaabb1aae105722dd623a06c6af8f7e58df69e79))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.22.0...v0.22.1

## [v0.22.0] - 2026-12-18

### Features

- Implement friend delete detection ([44556fa](https://github.com/Wesley-Young/Cecilia/commit/44556faed401b290bf489b06fab6bc123c47de4c))
- Support favorited market faces natively and in management UI ([e44fb33](https://github.com/Wesley-Young/Cecilia/commit/e44fb33736d40b7494e20cb69f73d0a76d8992d8))
- Implement custom face management ([cd88484](https://github.com/Wesley-Young/Cecilia/commit/cd88484958eeebf85aa2ee01f5fc1bd748406de5))
- Implement friend and group join request notification ([2f6ff78](https://github.com/Wesley-Young/Cecilia/commit/2f6ff78f745b621dcdf25b75cd435272df541855))

### Improvements & Refactors

- Replace redundant metadata chips with subtle typography ([b3cc983](https://github.com/Wesley-Young/Cecilia/commit/b3cc9836451a9438265f82c47600a2a15ce3d6b5))
- Remove redundant toasts ([3b18cbc](https://github.com/Wesley-Young/Cecilia/commit/3b18cbc402d6abd3ac1e0e421fa0c5444c45ea95))
- Remove legacy migrations ([e6437a6](https://github.com/Wesley-Young/Cecilia/commit/e6437a6927134f0e59489985e3cf556bdada7235))

### Other Changes

- Require following migration to be with notes ([951d7c7](https://github.com/Wesley-Young/Cecilia/commit/951d7c7f7916b73ae1d9f93610488f83588d60b9))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.21.1...v0.22.0

## [v0.21.1] - 2026-12-18

### Features

- Add animation effect settings ([#44](https://github.com/Wesley-Young/Cecilia/issues/44)) ([0b84773](https://github.com/Wesley-Young/Cecilia/commit/0b84773b52c515c8b23087f669c08d1ce5d09f5c))

### Improvements & Refactors

- Move renderer preferences into JSON ([d571d28](https://github.com/Wesley-Young/Cecilia/commit/d571d2853d0a66960d6af9d9efd814f9a7be9ab3))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.21.0...v0.21.1

## [v0.21.0] - 2026-12-17

### Features

- Enable reply segment to exist in constructed forwards ([caef8c9](https://github.com/Wesley-Young/Cecilia/commit/caef8c9814c9c00e3c85d2a6a2e2f920dc0341f2))
- Show sourcemap in error logs ([2c7a3e0](https://github.com/Wesley-Young/Cecilia/commit/2c7a3e052245ee7a4b13d1d4248a29cda3291f09))
- Implement collection viewer ([5f53b24](https://github.com/Wesley-Young/Cecilia/commit/5f53b24fb2d24b370fe9cbab1d0b9072739836da))
- Show toast on addCustomFace requested ([bf77439](https://github.com/Wesley-Young/Cecilia/commit/bf7743968b74fd7ea52fc25b5287c820cfd4e0a5))
- Display market face in 180 px ([2f34209](https://github.com/Wesley-Young/Cecilia/commit/2f34209683e6ece69df0e96c69878ac91de26284))

### Improvements & Refactors

- Make proxy configurable at login view ([17b36a0](https://github.com/Wesley-Young/Cecilia/commit/17b36a0472e6392316a58499bb8c4a56348ca985))
- Use interactive logo at about page ([afa6e3f](https://github.com/Wesley-Young/Cecilia/commit/afa6e3fac9c4d4d3eb8218ae6920c61be9921b9c))

### Other Changes

- Search for friend remarks in groups ([9c434e2](https://github.com/Wesley-Young/Cecilia/commit/9c434e23cf2374865e1c6cf87533176ee9dce4a7))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.20.1...v0.21.0

## [v0.20.1] - 2026-12-16

### Features

- Implement adding custom face ([ca71a2c](https://github.com/Wesley-Young/Cecilia/commit/ca71a2c1e0d6be69d8f66a0c5bc3bbf6c318ef36))
- Implement reaction bar animation ([b31b6a8](https://github.com/Wesley-Young/Cecilia/commit/b31b6a8d1880e03b35c032dad300bc0f4ba91969))
- Add on-demand transcription to voice messages ([34a713e](https://github.com/Wesley-Young/Cecilia/commit/34a713e11817bff5ce9ad61f487c76c33fbd7b73))

### Other Changes

- Put active conversation at tier 0 ([0af9dfd](https://github.com/Wesley-Young/Cecilia/commit/0af9dfde37aba62ffeca1e83a244897a3952751e))
- Put reply body and time into single line ([9be3399](https://github.com/Wesley-Young/Cecilia/commit/9be33995dd0fe4f715b380ecb706b00d25885576))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.20.0...v0.20.1

## [v0.20.0] - 2026-12-16

### Features

- Implement feed detail and comment view ([1fe3788](https://github.com/Wesley-Young/Cecilia/commit/1fe3788b3fd025f8f15b0a4b5c69b57694f8ced4))
- Implement chat search ([7d6fb47](https://github.com/Wesley-Young/Cecilia/commit/7d6fb47b7a53bc6ab0428601c22c6635fbf6751d))

### Improvements & Refactors

- Refine ux about qzone ([bff8cd6](https://github.com/Wesley-Young/Cecilia/commit/bff8cd6a4459c94e26e873ea453d146ad38e2595))

### Other Changes

- Bump acidify version to rc.93 ([19185cc](https://github.com/Wesley-Young/Cecilia/commit/19185ccb32880848fa53294ef1142b233840d0f5))
- Bump acidify version to rc.92 ([84d2b53](https://github.com/Wesley-Young/Cecilia/commit/84d2b5332a2659bc6b797a31b5b2ffbc918449dd))
- Query candidates on opening the dialog ([c94d6f8](https://github.com/Wesley-Young/Cecilia/commit/c94d6f84c5ff6018ced1c9560cf5e865cecee73a))
- Freeze the forward target list while its picker is open ([#42](https://github.com/Wesley-Young/Cecilia/issues/42)) ([b8c013d](https://github.com/Wesley-Young/Cecilia/commit/b8c013dfe4fe160b85a0a1c6b61f3a638a4c12d9))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.19.1...v0.20.0

## [v0.19.1] - 2026-12-15

### Features

- Implement mute all detection, align package version ([0e7f463](https://github.com/Wesley-Young/Cecilia/commit/0e7f463c6d280156d0d4065920279006d3897873))
- Add trusted publish workflow ([976e6ff](https://github.com/Wesley-Young/Cecilia/commit/976e6ff2ddc1c724a69b980b57e691215c314df9))
- Add plugin development instructions ([e98acd2](https://github.com/Wesley-Young/Cecilia/commit/e98acd253ccf6d4798ecb410c51903d51e8fc4ae))

### Improvements & Refactors

- Use pnpm version catalog ([28ec6d7](https://github.com/Wesley-Young/Cecilia/commit/28ec6d763652361484db3ef1d802d87d13aae942))
- Use SSO-based Qzone backend; refine rendering ([#41](https://github.com/Wesley-Young/Cecilia/issues/41)) ([c93ac1e](https://github.com/Wesley-Young/Cecilia/commit/c93ac1ecb1abdd4bb78603e089606fc62ba98e23))

### Other Changes

- Unescape group description ([ecc2e3f](https://github.com/Wesley-Young/Cecilia/commit/ecc2e3f98ee90628dd9b72ba437a732b374ca642))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.19.0...v0.19.1

## [v0.19.0] - 2026-12-14

### Features

- Add group mute detection ([c964ad8](https://github.com/Wesley-Young/Cecilia/commit/c964ad8767419276c4971b417f916e06e2fc0592))
- Implement desktop web quick-login bundled extension ([#38](https://github.com/Wesley-Young/Cecilia/issues/38)) ([b24bc04](https://github.com/Wesley-Young/Cecilia/commit/b24bc04b8d191b6250883e2c382f34671e16d4b7))
- Implement Qzone view ([902db44](https://github.com/Wesley-Young/Cecilia/commit/902db448ea6194604a086b05dd20c4b93e9b10a1))
- Implement displaying announcement cards ([f395f56](https://github.com/Wesley-Young/Cecilia/commit/f395f560bdfe43f133f5fb66e8725e0ad39a8285))

### Bug Fixes

- Fix the extra blank line after sending a message ([b391099](https://github.com/Wesley-Young/Cecilia/commit/b391099fd7027bfe819e1eb19537cbeb8e1a4196))
- Fix scrolling in dialogs, fix [#37](https://github.com/Wesley-Young/Cecilia/issues/37) ([945799c](https://github.com/Wesley-Young/Cecilia/commit/945799caa5edff0ea03c1296b903eeb5dc846f23))

### Improvements & Refactors

- Use "Cecilia Feedback" QQ group ([bb20c4a](https://github.com/Wesley-Young/Cecilia/commit/bb20c4ab9d306af88bceb83d10ed659169387b7b))

### Other Changes

- Sync lock file ([f76798b](https://github.com/Wesley-Young/Cecilia/commit/f76798b3f4038d10b0bea2957aa84fb1aa9866df))
- Group magic stickers in a single market face tab ([#40](https://github.com/Wesley-Young/Cecilia/issues/40)) ([4a5467b](https://github.com/Wesley-Young/Cecilia/commit/4a5467b47c1763dcc2eb43ef6126d1dc9f9e0049))
- Bump acidify version to rc.89 ([ea7e361](https://github.com/Wesley-Young/Cecilia/commit/ea7e3615481db200c8820e82f342e2823831462f))
- Put buttons in contact list into dropdown ([45c5631](https://github.com/Wesley-Young/Cecilia/commit/45c56310f0bc123da8841ced262590082fbb06b4))
- Setup release tooling ([e20b936](https://github.com/Wesley-Young/Cecilia/commit/e20b9360fa2a4307fc96822168bb9c6143d40628))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.18.0...v0.19.0

## [v0.18.0] - 2026-12-14

### Features

- Implement friend category and special care ([17082e8](https://github.com/Wesley-Young/Cecilia/commit/17082e8d63cc75a204aeacd699c752cd3550e52f))
- Implement image download progress feedback ([7b78170](https://github.com/Wesley-Young/Cecilia/commit/7b78170c0fef27eaf7a2d59b3f0267054177b535))
- Implement new core and renderer API for plugins ([da0fc59](https://github.com/Wesley-Young/Cecilia/commit/da0fc594290ee47dec0c3f590b54c3347e94582d))
- Warn the user to scan QR code via system browser ([fc1e962](https://github.com/Wesley-Young/Cecilia/commit/fc1e962b1fbb89f9cf225f8b022073547dd437ba))
- Implement group card LightApp display ([e80046d](https://github.com/Wesley-Young/Cecilia/commit/e80046df940666a4c2f35220a445f46e6abfec24))

### Bug Fixes

- Fix kick handling and implement offline notice dialog ([fff8ec0](https://github.com/Wesley-Young/Cecilia/commit/fff8ec063095cdce40e4fffc828d7ce781e7f9c0))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.17.2...v0.18.0

## [v0.17.2] - 2026-12-14

### Features

- Support cancelling update ([2bcb70c](https://github.com/Wesley-Young/Cecilia/commit/2bcb70c0a0ce5ed9b78bcfecf5bb43a2e25f4f11))

### Bug Fixes

- Fix import failure ([b225746](https://github.com/Wesley-Young/Cecilia/commit/b225746019117ca9f3c565902ac5f5d26a3a720d))

### Performance

- Throttle notification sounds globally and mute them while focused ([#35](https://github.com/Wesley-Young/Cecilia/issues/35)) ([01dc82e](https://github.com/Wesley-Young/Cecilia/commit/01dc82e962e9758eface7db42495818234762d43))
- Cache chat images on disk ([#36](https://github.com/Wesley-Young/Cecilia/issues/36)) ([64e1923](https://github.com/Wesley-Young/Cecilia/commit/64e19239adc4b49984886f9b1eff5bb9449df862))

### Improvements & Refactors

- Replace original Velopack with custom TS impl ([0c5dd6a](https://github.com/Wesley-Young/Cecilia/commit/0c5dd6ab2a9e2b6f0965958e33adce8e3e77e13c))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.17.1...v0.17.2

## [v0.17.1] - 2026-12-14

### Features

- Add prepack script to Plugin SDK ([7c746bb](https://github.com/Wesley-Young/Cecilia/commit/7c746bbd5b5f813113bc461fca91bd109686fa46))

### Bug Fixes

- Fix unexpected trace-level logging of Velopack ([524b88d](https://github.com/Wesley-Young/Cecilia/commit/524b88d565825d61a2e2250734b5c8beb38cd2b4))

### Improvements & Refactors

- Move shared logic into independent packages ([e969fef](https://github.com/Wesley-Young/Cecilia/commit/e969fef7d8719075d8f0fabed678168ec3b9b434))
- Make the script environment variables cross-platform ([#34](https://github.com/Wesley-Young/Cecilia/issues/34)) ([dc94468](https://github.com/Wesley-Young/Cecilia/commit/dc94468be51e19023c69d04baa5e91743e059c18))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.17.0...v0.17.1

## [v0.17.0] - 2026-12-13

### Features

- Implement plugin details dialog ([5e16765](https://github.com/Wesley-Young/Cecilia/commit/5e1676500b85d661e68ef6618bddeb93b2e34430))
- Add anti-recall example plugin ([a05b050](https://github.com/Wesley-Young/Cecilia/commit/a05b050d6b1b744447263b4d154d38d3eff89a1e))
- Add message row renderer hook and MessageSegments UI primitive ([d14f02c](https://github.com/Wesley-Young/Cecilia/commit/d14f02cf9269e21c75295cf495f9d3078af8ecb6))
- Add command palette, plugin shortcuts, rich menus, and composer triggers/hooks ([c13fc18](https://github.com/Wesley-Young/Cecilia/commit/c13fc18930da0d84f576c3f9436c4bf2885dd034))
- Expose domain facades, workspace controls, and live event bus in plugin SDK ([9605046](https://github.com/Wesley-Young/Cecilia/commit/9605046fa897a9cb6b53d9083b7c900763ef2213))
- Add hot reload chapter to skill ([4f8a092](https://github.com/Wesley-Young/Cecilia/commit/4f8a092a65688303b8297c1c107fbc7a1a22fd94))
- Implement dev mode and plugin hot reload ([3941f9b](https://github.com/Wesley-Young/Cecilia/commit/3941f9b25e00193ffd5469d202fb4ef66e9ba0bf))
- Add plugin development skill ([1d67639](https://github.com/Wesley-Young/Cecilia/commit/1d67639bc79878d7bc7ef25b646c14ef2467d6c0))

### Bug Fixes

- Fix muted text at config dialog ([c56ab6b](https://github.com/Wesley-Young/Cecilia/commit/c56ab6ba6706d78f68148e5891db00b6bcb373e3))

### Improvements & Refactors

- Expand SDK UI bridge and env helpers, migrate bundled and example plugins ([ff61010](https://github.com/Wesley-Young/Cecilia/commit/ff6101088921cc2f342463e5d23b3f7c8b701a86))
- Refactor plugin renderers to composable chains and clean up specialized props ([9231bf3](https://github.com/Wesley-Young/Cecilia/commit/9231bf3d70929a76691561c3a11f2f6e27f84813))
- Overhaul plugin SDK permissions, configSchema, storage, and managed cache ([d839c58](https://github.com/Wesley-Young/Cecilia/commit/d839c58fffbaca9517f20097232cbe4258e9668c))
- Refine plugins section ([39c7ff9](https://github.com/Wesley-Young/Cecilia/commit/39c7ff93e75513825959d7ea36486ee91c0cacef))

### Documentation

- Update dev skill ([255c339](https://github.com/Wesley-Young/Cecilia/commit/255c33925578200cc9c64a07feb9a6938f02acf8))
- Append extensions & plugin SDK section ([7fcc896](https://github.com/Wesley-Young/Cecilia/commit/7fcc8961892f53eae406883c408102a6b222e048))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.16.0...v0.17.0

## [v0.16.0] - 2026-12-13

### Features

- Implement quote jumping, fix [#33](https://github.com/Wesley-Young/Cecilia/issues/33) ([121b41b](https://github.com/Wesley-Young/Cecilia/commit/121b41b20a7eee2fecf39f27bc2889132e97c842))
- Implement quick reply plugin as example ([c6c981a](https://github.com/Wesley-Young/Cecilia/commit/c6c981a959ec9ae142b65b3e7bb7ced72f830fbe))
- Add Popover and Stack to plugin UI bridge and fix TextField width ([db4dc9f](https://github.com/Wesley-Young/Cecilia/commit/db4dc9f3489bad3d40288f35131aa95bed92d2c0))
- Implement plugin SDK ([b35bc36](https://github.com/Wesley-Young/Cecilia/commit/b35bc36cc43ca9ea9f99dd7018544b3b0a441aa6))
- Implement installing from Zip ([d7104c5](https://github.com/Wesley-Young/Cecilia/commit/d7104c550e2b8295a309194d017e9d193129f9a6))
- Implement external plugin loading ([80d26a1](https://github.com/Wesley-Young/Cecilia/commit/80d26a181159f48ed1f674a8525ba18b4dd328e7))
- Enable hot reload for bundled plugin source files ([e22f1ed](https://github.com/Wesley-Young/Cecilia/commit/e22f1ed25ff072dcb6b47c5e1a7fe2b6a47b63b9))
- Implement group features as extensions ([69670d6](https://github.com/Wesley-Young/Cecilia/commit/69670d6beaffda4988e302fbb5df5facc12bcb18))
- Implement extensions; migrate 4 builtin functionalities ([1d140a3](https://github.com/Wesley-Young/Cecilia/commit/1d140a3923e9e4143f1678593e1c495dc82d0123))

### Improvements & Refactors

- Free keyboard from selected img, support pasting files ([#32](https://github.com/Wesley-Young/Cecilia/issues/32)) ([85bdb45](https://github.com/Wesley-Young/Cecilia/commit/85bdb454c8f403b8140690e811eae7229d559900))
- Remove project config ([03a20dc](https://github.com/Wesley-Young/Cecilia/commit/03a20dc4b3f2d21f147ef240ac75909354c9aad6))
- Use face-pop style within reaction bar ([17724b0](https://github.com/Wesley-Young/Cecilia/commit/17724b0dafd6d4e77def0b9ca4d354464e33bc4a))
- Decouple message and media services into extensions ([7d0d18c](https://github.com/Wesley-Young/Cecilia/commit/7d0d18c9e26439494fefdf861cd007d26394ca52))
- Adopt the orthogonal design with source & essential flags ([9acbb74](https://github.com/Wesley-Young/Cecilia/commit/9acbb74e89b3a98d8a0a0ef99c5aa5c72483a4ed))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.15.0...v0.16.0

## [v0.15.0] - 2026-12-13

### Features

- Implement viewing & downloading file within forward ([b2a1936](https://github.com/Wesley-Young/Cecilia/commit/b2a193637e47f020cbf7bf714844676781d68973))
- Show group remarks if present ([#27](https://github.com/Wesley-Young/Cecilia/issues/27)) ([cfe13b1](https://github.com/Wesley-Young/Cecilia/commit/cfe13b112fd9b14048f79fe2b54c6a3f5dbf3355))

### Improvements & Refactors

- Make continuous right click possible, fix [#30](https://github.com/Wesley-Young/Cecilia/issues/30) ([36159f0](https://github.com/Wesley-Young/Cecilia/commit/36159f00957e3144a4a21fa69ce8f3d74cd61e2a))
- Migrate to acidify V2 ([b7f393b](https://github.com/Wesley-Young/Cecilia/commit/b7f393bb9cfdd44c54bda0e56e231c311bf3b8b7))
- Refactor appearance settings page; optimize animations & interactions ([#28](https://github.com/Wesley-Young/Cecilia/issues/28)) ([42ca34e](https://github.com/Wesley-Young/Cecilia/commit/42ca34e5e38296beb3653a073ccf6ee668fe302b))
- Drop the picture position counter in the image viewer ([#26](https://github.com/Wesley-Young/Cecilia/issues/26)) ([432c9af](https://github.com/Wesley-Young/Cecilia/commit/432c9af47fe0a6c8885060d4b5087aaaaa0245e6))
- Rearrange settings ([1e97065](https://github.com/Wesley-Young/Cecilia/commit/1e970653be9cb306dec7241bb0a932837cfc1ee4))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.14.2...v0.15.0

## [v0.14.2] - 2026-12-12

### Features

- Implement clear credentials dialog at login view ([2a724c0](https://github.com/Wesley-Young/Cecilia/commit/2a724c087274d7f3d4369b71623951137d5d90d2))
- Implement image drag'n'drop towards other conversations ([d4ebfeb](https://github.com/Wesley-Young/Cecilia/commit/d4ebfebdc515891f3d1b826fcbf81ff1f039a278))
- Implement messages' passing/disappearing in composer ([bfefa74](https://github.com/Wesley-Young/Cecilia/commit/bfefa7415bacfbe84af3a58980383287fcd58bd4))
- Implement controlled avatar cache ([9fdd3b2](https://github.com/Wesley-Young/Cecilia/commit/9fdd3b20de334664e76f67c675eaf484a09a0396))

### Bug Fixes

- Fix unexpected height change of composer ([0d95ece](https://github.com/Wesley-Young/Cecilia/commit/0d95ece1a800ed76a99e3efccf217a40d9268c7a))

### Improvements & Refactors

- Refine group assistant display ([04b877d](https://github.com/Wesley-Young/Cecilia/commit/04b877d586d4590c7d75808fd943296d911bd743))
- Follow official QQ order when showing market faces ([baaf6f9](https://github.com/Wesley-Young/Cecilia/commit/baaf6f98c351ba68c88bbe38d015de480c4bc31b))
- Keep pinned groups inside the group assistant / shielded groups ([#24](https://github.com/Wesley-Young/Cecilia/issues/24)) ([b7445f1](https://github.com/Wesley-Young/Cecilia/commit/b7445f11dc38385c75a47ce99e81c51a4f316ab4))
- Shrink composer; simplify descriptions ([#19](https://github.com/Wesley-Young/Cecilia/issues/19)) ([d377c02](https://github.com/Wesley-Young/Cecilia/commit/d377c02058828ba16262977a84abd80ea9be67b1))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.14.1...v0.14.2

## [v0.14.1] - 2026-12-12

### Features

- Implement set group msg mask from dropdown ([#22](https://github.com/Wesley-Young/Cecilia/issues/22)) ([58c190f](https://github.com/Wesley-Young/Cecilia/commit/58c190f9e98eeeb42f6a051444059d1d20ea0690))
- Implement background color picker under multiple modes & themes ([#20](https://github.com/Wesley-Young/Cecilia/issues/20)) ([af29b77](https://github.com/Wesley-Young/Cecilia/commit/af29b774133571f7c308467c7f30b2e028b8d900))
- Add multiple themes ([#18](https://github.com/Wesley-Young/Cecilia/issues/18)) ([0ca16cb](https://github.com/Wesley-Young/Cecilia/commit/0ca16cbfed64aef97c0a8a8e5b8abff641605078))
- Support window title template ([#12](https://github.com/Wesley-Young/Cecilia/issues/12)) ([e985aff](https://github.com/Wesley-Young/Cecilia/commit/e985aff95174cdfc07cb0024cccf086af70211e4))
- Implement interface zoom slider ([#9](https://github.com/Wesley-Young/Cecilia/issues/9)) ([453aa77](https://github.com/Wesley-Young/Cecilia/commit/453aa77bf8c8fdac9ec160bc9dfdcc3006366ee6))
- Implement pinning group assistant ([#10](https://github.com/Wesley-Young/Cecilia/issues/10)) ([b25b380](https://github.com/Wesley-Young/Cecilia/commit/b25b3803dced4f8c2ce99e14ae6fbce4a70237d7))
- Implement desktop notifications on Linux ([#14](https://github.com/Wesley-Young/Cecilia/issues/14)) ([fe78c61](https://github.com/Wesley-Young/Cecilia/commit/fe78c61fc7242f81068ecfac9991774acce9a919))

### Bug Fixes

- Fix image aliasing on Windows ([#23](https://github.com/Wesley-Young/Cecilia/issues/23)) ([b57d13c](https://github.com/Wesley-Young/Cecilia/commit/b57d13cf6416b21d7ad8ffebb2f2eaeda7043843))
- Fix pasting images copied from composer ([#21](https://github.com/Wesley-Young/Cecilia/issues/21)) ([917c295](https://github.com/Wesley-Young/Cecilia/commit/917c29516c6c6a3e421201b01ec0934eba11664e))

### Improvements & Refactors

- Unify & support custom hotkeys ([#15](https://github.com/Wesley-Young/Cecilia/issues/15)) ([4400eb9](https://github.com/Wesley-Young/Cecilia/commit/4400eb9cda71699e1fc5e948f76b11c202e2b42c))
- Keep tail pinned after a hidden window ([#13](https://github.com/Wesley-Young/Cecilia/issues/13)) ([f2c7d22](https://github.com/Wesley-Young/Cecilia/commit/f2c7d22af76938526b9bec43e3fb5cf1fbb01cf0))
- Find contacts without a chat in search ([#11](https://github.com/Wesley-Young/Cecilia/issues/11)) ([24dba43](https://github.com/Wesley-Young/Cecilia/commit/24dba43a9c94d51bc259a759c896d42916781774))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.14.0...v0.14.1

## [v0.14.0] - 2026-12-11

### Features

- Implement single msg forwarding ([f554653](https://github.com/Wesley-Young/Cecilia/commit/f554653cb825322e72f5e8f0dbae80f1759cd70b))
- Implement multimsg forward ([d87c3c4](https://github.com/Wesley-Young/Cecilia/commit/d87c3c48aa6fe5beaf002412194a7b28a791d812))
- Add sleep detection; add syncing status ([fd36c73](https://github.com/Wesley-Young/Cecilia/commit/fd36c733954913a9c2a384642ff5158135e43942))
- Implement storage management ([f766d7e](https://github.com/Wesley-Young/Cecilia/commit/f766d7e73c7fc0f65a1b87d27d626d75f3fb1911))

### Improvements & Refactors

- Refine forward target dialog ([39887c4](https://github.com/Wesley-Young/Cecilia/commit/39887c4e310ef6b113027439763384711fa25780))
- Make mention elem clickable to insert into composer ([#8](https://github.com/Wesley-Young/Cecilia/issues/8)) ([0bfe274](https://github.com/Wesley-Young/Cecilia/commit/0bfe27421c4e47da8adaa3086b8a1f54cb64fab5))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.13.2...v0.14.0

## [v0.13.2] - 2026-12-11

### Features

- Implement file drag'n'drop ([69d5da1](https://github.com/Wesley-Young/Cecilia/commit/69d5da10a3e120df8a3696bd1e988669c1fcb234))
- Implement Space as exit hotkey for ImageViewer ([5a2caa7](https://github.com/Wesley-Young/Cecilia/commit/5a2caa7144b4fac0e2be35097bff005572a6f380))
- Implement async jump to original msg ([15176f6](https://github.com/Wesley-Young/Cecilia/commit/15176f61976d7e5f3a09a28b71c10c92af65577f))
- Implement auto fetching older msg & jump to original msg for img viewer ([4906cc1](https://github.com/Wesley-Young/Cecilia/commit/4906cc151308b1f0a8b0f7504065e7dd6e4202ae))
- Implement unread message button ([778765f](https://github.com/Wesley-Young/Cecilia/commit/778765f72d069e893c2f2cb591738b75c4a2ecd8))

### Performance

- Optimize overlay scrollbars ([d37ce42](https://github.com/Wesley-Young/Cecilia/commit/d37ce42ee4ef838487de576bae6a46bc15106a08))
- Optimize main view ([cafa70d](https://github.com/Wesley-Young/Cecilia/commit/cafa70de5ad86dda0a6658acbc0945b643e7895e))

### Improvements & Refactors

- Remove button from img viewer ([efbaff6](https://github.com/Wesley-Young/Cecilia/commit/efbaff656c2cccb491a778fdb7aae4365346f301))

### Other Changes

- Improve customization for composer buttons ([4a983a0](https://github.com/Wesley-Young/Cecilia/commit/4a983a05211f4c5358a20ed8e1e071d58cafc232))
- Persist file upload state in app-level ([a1a30ab](https://github.com/Wesley-Young/Cecilia/commit/a1a30ab4ed9e728f1d164ef6b9135470f923143e))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.13.1...v0.13.2

## [v0.13.1] - 2026-12-11

### Features

- Implement video player ([f52b374](https://github.com/Wesley-Young/Cecilia/commit/f52b374132f98605536e9245218df6155e7da7f5))
- Implement fast account switching ([5c0038b](https://github.com/Wesley-Young/Cecilia/commit/5c0038b30cfd9a4206ee956b25c5130619597c7a))
- Add indicator for messages being recalled ([4c06476](https://github.com/Wesley-Young/Cecilia/commit/4c064766f5b3a6ba5c108f3e23809fde2b232985))
- Implement fast recall via KeyUp ([c10b929](https://github.com/Wesley-Young/Cecilia/commit/c10b9296ec8346956ed9755264f2db321e0b6141))

### Improvements & Refactors

- Make appinfo appear in descending order ([d1b3a3f](https://github.com/Wesley-Young/Cecilia/commit/d1b3a3fb3ecf1a97ba01e9a2ca0e3d1c45fb7a26))

### Other Changes

- Bump core to rc.78, adding Linux 54395 Appinfo ([be45256](https://github.com/Wesley-Young/Cecilia/commit/be45256afeefbdea818bf147a55c25d307f1a001))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.13.0...v0.13.1

## [v0.13.0] - 2026-12-10

### Features

- Implement video thumb display ([a789c3b](https://github.com/Wesley-Young/Cecilia/commit/a789c3b5f8e5e8af966812400ca5ec987dd8de05))
- Implement message read status sync ([b53bf97](https://github.com/Wesley-Young/Cecilia/commit/b53bf97e2fbb703fd33147e469afdbb421e434c3))
- Support enhanced mode for gh preview ([cb8376c](https://github.com/Wesley-Young/Cecilia/commit/cb8376c0be6b38c2f7a6eab5ba61ec4d412213cd))
- Implement system notification ([5e63104](https://github.com/Wesley-Young/Cecilia/commit/5e63104fa1f2401a56d20debe859b3706ef7eb5b))
- Implement group member muting ([95b8e05](https://github.com/Wesley-Young/Cecilia/commit/95b8e05952dec50635549abdec56677345cab64a))
- Implement multiple group events ([4c98c2d](https://github.com/Wesley-Young/Cecilia/commit/4c98c2d139294de1352206d2220cb183b68a8c26))
- Implement setting friend remark and group ([52f3337](https://github.com/Wesley-Young/Cecilia/commit/52f3337c9841f82802c016a11f8574d0622d8767))
- Implement custom overlay scrollbar ([a91d32a](https://github.com/Wesley-Young/Cecilia/commit/a91d32a109335c8fd2f21d1428dddb79ecaaaf1d))
- Implement complete HSB pallete ([484728c](https://github.com/Wesley-Young/Cecilia/commit/484728c0d5928f45e2bbcbf3a25248148c6d8f6d))

### Bug Fixes

- Fix mention/reply notify button direction ([132f5f3](https://github.com/Wesley-Young/Cecilia/commit/132f5f37b901b33c577a6cb41ad09ba58dabae2b))
- Fix latest release resolution ([7ca6cbd](https://github.com/Wesley-Young/Cecilia/commit/7ca6cbd3e6ff7b35a5a96d5c100957da8f332795))

### Other Changes

- Include Windows portable build ([87c4397](https://github.com/Wesley-Young/Cecilia/commit/87c43972fde2f3a192acebffc0784abc472bf05b))
- Build and release Linux x64 AppImage with Velopack ([#7](https://github.com/Wesley-Young/Cecilia/issues/7)) ([6e8e2c5](https://github.com/Wesley-Young/Cecilia/commit/6e8e2c5420053b4971ea41ff4c096cab3f0fe64c))
- Update demo screenshot ([1208979](https://github.com/Wesley-Young/Cecilia/commit/120897916b9cfb67c1d0ce6e166b7f96529b177d))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.12.1...v0.13.0

## [v0.12.1] - 2026-12-10

### Features

- Implement reply repeating ([b5e153c](https://github.com/Wesley-Young/Cecilia/commit/b5e153c8a4fd14d3a2ccc7608b8d458043b15026))
- Implement composer button preference ([da3f83e](https://github.com/Wesley-Young/Cecilia/commit/da3f83eb2faa6afb0129199fe0ccff1f5c058944))
- Implement floating composer ([c044804](https://github.com/Wesley-Young/Cecilia/commit/c0448040ffc3a3cb70261ebe142d18d6dc4d993a))
- Add category for shielded groups ([c06e220](https://github.com/Wesley-Young/Cecilia/commit/c06e2204c57f8fb533098270f76c355b346feec4))

### Improvements & Refactors

- Refine bubble text size preview ([5a01968](https://github.com/Wesley-Young/Cecilia/commit/5a01968d7ebc3e476243838b1d9b67b2863a13c2))
- Make quote button jumpable even when missing ([e5ccf7a](https://github.com/Wesley-Young/Cecilia/commit/e5ccf7a5c5a87db18b82d43d46d235cd43dc2932))

### Other Changes

- Pangu every message on rendering ([a034d4f](https://github.com/Wesley-Young/Cecilia/commit/a034d4fde23ba0dd358807c10f87555cbb87f2ad))
- Correctly resolve quoted msg by cascading query ([16a149f](https://github.com/Wesley-Young/Cecilia/commit/16a149fcb91c03e6fedd66393bde5ab9e78d027e))
- Store appearence settings into main process; implement dyed bg and subdued bubble ([#6](https://github.com/Wesley-Young/Cecilia/issues/6)) ([a3c1aae](https://github.com/Wesley-Young/Cecilia/commit/a3c1aae10d71ec7473d1f34e4dfafaa952ecb219))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.12.0...v0.12.1

## [v0.12.0] - 2026-12-09

### Features

- Implement approved friend req dialog ([66b98da](https://github.com/Wesley-Young/Cecilia/commit/66b98da056e855fff452fca635052c1f03f0c883))
- Implement file upload progress indication ([64af1ad](https://github.com/Wesley-Young/Cecilia/commit/64af1ad6734eba8c4fbfd60f91d6775865a76208))
- Implement info sync ([f83d006](https://github.com/Wesley-Young/Cecilia/commit/f83d0063014a8d9f5cee18566264e69d23e43b40))
- Implement iconized level display ([4fd0a8b](https://github.com/Wesley-Young/Cecilia/commit/4fd0a8bb13c8ab2a94426a649fc1e4186510518c))
- Implement pin set and unset ([8e7a872](https://github.com/Wesley-Young/Cecilia/commit/8e7a8727db0da6de7dda08bdb373c78ba9b9cef1))
- Implement mention, mention all and reply notice in conversation list ([9005e8c](https://github.com/Wesley-Young/Cecilia/commit/9005e8ca276610ed73db2a05567ca56c5b15e89d))

### Improvements & Refactors

- Refine debounce strategy ([3f846da](https://github.com/Wesley-Young/Cecilia/commit/3f846da1ec62c405644f8f9fdf27a49c671936b6))

### Other Changes

- Improve contact caching ([80899f4](https://github.com/Wesley-Young/Cecilia/commit/80899f4b0da0f2ec5aca9ed3ce89be17a2754d15))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.11.1...v0.12.0

## [v0.11.1] - 2026-12-08

### Features

- Support fetching missing face details ([066e65a](https://github.com/Wesley-Young/Cecilia/commit/066e65aba6b5e0858be4626ade51836e7f7a1732))

### Improvements & Refactors

- Use acidify-core build 75, fixing reply parsing ([7947117](https://github.com/Wesley-Young/Cecilia/commit/794711767674b91e8c1b414347af184fd8279e8f))
- Use uqr for QR code rendering; intercept qm.qq.com link ([c59542c](https://github.com/Wesley-Young/Cecilia/commit/c59542c7db39833dce03cb94fd1d8e6fa2400911))
- Use acidify-core build 74, fixing XML parsing ([baeffa5](https://github.com/Wesley-Young/Cecilia/commit/baeffa54df09823af28b5d4a51fe9fcf3247134d))

### Other Changes

- Update slogan and add preview ([b2ae104](https://github.com/Wesley-Young/Cecilia/commit/b2ae104c2f0241235a45650fd6f9d45114bd1050))
- Improve synthetic data; improve sorting ([89f6281](https://github.com/Wesley-Young/Cecilia/commit/89f62815738f273b7d32e43252a735484c1b538f))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.11.0...v0.11.1

## [v0.11.0] - 2026-12-08

### Features

- Support super face repetition ([dad62c2](https://github.com/Wesley-Young/Cecilia/commit/dad62c240e5029846281783439bfb43ab553354c))
- Implement Docker build flow ([07d4113](https://github.com/Wesley-Young/Cecilia/commit/07d4113c405dddfd475da00e692f7262beccfd03))
- Implement set special title ([dc171c9](https://github.com/Wesley-Young/Cecilia/commit/dc171c9026fc244d75e2763f3207a853f2b44c87))
- Display capsule for group title & lv ([faa2861](https://github.com/Wesley-Young/Cecilia/commit/faa28618aa51bf17b4239148d84426c812569c5d))
- Add auto update entrance to login view ([35ccd9b](https://github.com/Wesley-Young/Cecilia/commit/35ccd9bc048847f75892ab38c1469348de1c5d72))
- Implement independent server CLI ([14ec87a](https://github.com/Wesley-Young/Cecilia/commit/14ec87a4842d5eb1919fb5b7f2072a81363de8c5))
- Implement profile card display in recall tip ([44ec25c](https://github.com/Wesley-Young/Cecilia/commit/44ec25c633d422d8552946bad6e6a7fcfaa27f0d))
- Add protection over protocol version ([deae8c2](https://github.com/Wesley-Young/Cecilia/commit/deae8c28dcbc7f8abdadc61f0dc7e57668aee3d9))
- Implement remote mode over HTTP/2 ([68bb405](https://github.com/Wesley-Young/Cecilia/commit/68bb405bf2df5bd5a21d6b59410d6961f381da09))
- Implement sending private and group files ([475f058](https://github.com/Wesley-Young/Cecilia/commit/475f05897aa5b28ebc6b1015f08f7f87f1e43dbc))

### Improvements & Refactors

- Refine README ([4fcdf38](https://github.com/Wesley-Young/Cecilia/commit/4fcdf383183ec5f655e71cd017a953b32c07efe7))
- Move backend card to account category ([82b4da7](https://github.com/Wesley-Young/Cecilia/commit/82b4da790e711e660e0b51588d885abd9e604db6))
- Refine system info card layout ([c19d7ca](https://github.com/Wesley-Young/Cecilia/commit/c19d7ca453317e27fee04da664d546850b944ca2))
- Decouple Account and Main process, zero disk migration ([c2965aa](https://github.com/Wesley-Young/Cecilia/commit/c2965aab512aae9382059f2139f571168c02604a))

### Other Changes

- No longer clear session when logging out ([9d65917](https://github.com/Wesley-Young/Cecilia/commit/9d659176523898d5be26ab6a454490d5d40b3ea5))
- Separate account backend def and impl ([a06f2aa](https://github.com/Wesley-Young/Cecilia/commit/a06f2aad8a38fb95ec47b809f5a73e86a78a6fdd))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.10.0...v0.11.0

## [v0.10.0] - 2026-12-08

### Features

- Implement custom face picker with local history ([f403d52](https://github.com/Wesley-Young/Cecilia/commit/f403d52fc689352fc56470a11584252a6547f5b9))
- Implement market face repetition ([3f9088d](https://github.com/Wesley-Young/Cecilia/commit/3f9088dd17321e44b6514a9e1b8808f66d435685))
- Implement custom summary for images and stickers ([4ac1fe1](https://github.com/Wesley-Young/Cecilia/commit/4ac1fe14b79aec55c5ddd6274d410d2170a82adc))
- Implement custom menu bar ([a0681b1](https://github.com/Wesley-Young/Cecilia/commit/a0681b19bab215c9e1d5a34782f6fb9b39928881))
- Implement bot instance destroy, login uin mismatch detection ([6675151](https://github.com/Wesley-Young/Cecilia/commit/667515196416a6618e171718cd297a56db3077e2))

### Bug Fixes

- Fix doubleclick conflict ([a286e30](https://github.com/Wesley-Young/Cecilia/commit/a286e3072906c46775d0c3f8ac194f34f0ee437e))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.9.1...v0.10.0

## [v0.9.1] - 2026-12-07

### Features

- Implement paginated fetch of group files ([49c5061](https://github.com/Wesley-Young/Cecilia/commit/49c506161a50006b6b21fc8bbd0736d2863da8eb))
- Implement GIF copying within app ([edcdb75](https://github.com/Wesley-Young/Cecilia/commit/edcdb7522b3558fbca82cd523a8e3084641a2392))
- Implement massive reply navigation ([d090ab7](https://github.com/Wesley-Young/Cecilia/commit/d090ab7df7064ae3534dd8538cd0483f61f99fa9))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.9.0...v0.9.1

## [v0.9.0] - 2026-12-07

### Features

- Implement custom CSS injection ([e6a2516](https://github.com/Wesley-Young/Cecilia/commit/e6a2516a66804d43a72b99bf17a5bdaeb9a3bccf))
- Implement friend and group notification ([1301ae0](https://github.com/Wesley-Young/Cecilia/commit/1301ae0c6489ac3e556adde467ab980baf7e63c9))

### Bug Fixes

- Avoid persisting mismatched account session on login ([7c7c57e](https://github.com/Wesley-Young/Cecilia/commit/7c7c57ee35151bf2c6448239cd549b46f5bfcc11))

### Improvements & Refactors

- Remove legacy data migration ([eea312b](https://github.com/Wesley-Young/Cecilia/commit/eea312be055ff69e53a64205ce2c7dfbe1e9fd44))
- Keep still-referenced and in-flight local images when pruning ([7a313ec](https://github.com/Wesley-Young/Cecilia/commit/7a313ecd71ced6a827593fc2c8a3d3a320d313ae))
- Refine frontend design guidelines in AGENTS.md ([f17d409](https://github.com/Wesley-Young/Cecilia/commit/f17d409dd33d388f2c1f1fee2e3524b3f4468823))
- Replace middot-separated status text with Chip badges ([8e45e1f](https://github.com/Wesley-Young/Cecilia/commit/8e45e1fd5795fe659eeb1d50b03363c55dbb1ad3))
- Unify typography, monospace identifiers, and overlay shadow tokens ([6c7ea1d](https://github.com/Wesley-Young/Cecilia/commit/6c7ea1dee8a04b27df3ffab22075d4d7013507f3))
- Unify error retry states and toast style ([fb5b91b](https://github.com/Wesley-Young/Cecilia/commit/fb5b91bf1dfd8d46529ce840b173dec531ff125a))
- Unify focus rings, accent-soft tints, and hover states ([e692909](https://github.com/Wesley-Young/Cecilia/commit/e692909e84faab12d26a708afce812dffd8f7f43))
- Unify card surfaces, pane top strips, and settings spacing ([ca970b2](https://github.com/Wesley-Young/Cecilia/commit/ca970b27530664db6f00ce07acd4bbb0db61178b))
- Unify settings and dialog button variants and sizes ([ce47efc](https://github.com/Wesley-Young/Cecilia/commit/ce47efc670392d91692485cd997b8ccfefbb1973))
- Unify tabs, badges, and context menu components ([f080e16](https://github.com/Wesley-Young/Cecilia/commit/f080e1662fb3072e2550901a57a5d92f5d60afcf))
- Refine about display ([69fd9e0](https://github.com/Wesley-Young/Cecilia/commit/69fd9e07dfff49b1c8322edaf76e178341bf7ad7))

### Other Changes

- Split ChatStore into outgoing, image transfer, and file download coordinators ([07f79fe](https://github.com/Wesley-Young/Cecilia/commit/07f79fee56f7dab0f3d23331265977475130f5ad))
- Standardize plugin directories into index and service files ([0344da1](https://github.com/Wesley-Young/Cecilia/commit/0344da1f4458edf2d58e522617947c79e51af731))
- Order live conversation updates by server seq before timestamp ([10fc3da](https://github.com/Wesley-Young/Cecilia/commit/10fc3da3d9fe42a4a24a91aba3e496e2f0acc618))
- Preserve account process restart backoff across retries ([5b950b4](https://github.com/Wesley-Young/Cecilia/commit/5b950b4cfff6719f56dc128d7caed585c6bfbe32))
- Merge adjacent text segments ([84b2eaa](https://github.com/Wesley-Young/Cecilia/commit/84b2eaa1e5cdda17f3fc15dc1f1417146c4c46da))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.8.0...v0.9.0

## [v0.8.0] - 2026-12-07

### Features

- Implement LaTeX rendering ([e154183](https://github.com/Wesley-Young/Cecilia/commit/e15418373edc944f684f25e7b36d3033d2ac4243))
- Implement markdown rendering ([9049e09](https://github.com/Wesley-Young/Cecilia/commit/9049e0941229ad861e0db08e946191fa9a666917))
- Implement group essence message ([300185b](https://github.com/Wesley-Young/Cecilia/commit/300185b35428b7529c464aa1a9914a132f597ac6))
- Add placeholder for group announcement ([d84b7fc](https://github.com/Wesley-Young/Cecilia/commit/d84b7fc6cdead8d09d1046fe24fc863e9a9d714d))

### Improvements & Refactors

- Make peer avatar previewable ([fcad4ea](https://github.com/Wesley-Young/Cecilia/commit/fcad4ea4fe32c2b5d228450038b878f4c1b008a9))
- Make peer info in group announcement view clickable ([eb0f3d4](https://github.com/Wesley-Young/Cecilia/commit/eb0f3d41a5ce3a96912e3a790a27da5c2a4deb49))
- Remove msg mask label from group detail card ([88418d1](https://github.com/Wesley-Young/Cecilia/commit/88418d14af7a1eaa7b6ecc942f84fa39502640ec))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.7.1...v0.8.0

## [v0.7.1] - 2026-12-06

### Features

- Implement long picture mode ([9ed0fc1](https://github.com/Wesley-Young/Cecilia/commit/9ed0fc1c66680ec58924e6bb2656d73c8d853fc5))
- Implement group assistant view ([9ee2086](https://github.com/Wesley-Young/Cecilia/commit/9ee2086498b6fffb1bd111c5d2d15f61839e7908))
- Implement detailed reaction list ([da3e912](https://github.com/Wesley-Young/Cecilia/commit/da3e91212a068c108d62b578b06ad832565bced3))

### Bug Fixes

- Fix app drag size ([183853e](https://github.com/Wesley-Young/Cecilia/commit/183853e4a6d7759347681a8532976263bca891ee))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.7.0...v0.7.1

## [v0.7.0] - 2026-12-06

### Features

- Implement nudge; refine dropdown menu ([c3f7fac](https://github.com/Wesley-Young/Cecilia/commit/c3f7fac9176d7b549f07a00faf21a1fda5751227))

### Bug Fixes

- Fix color transition bug ([c20ec49](https://github.com/Wesley-Young/Cecilia/commit/c20ec4932f62fb4b06a91dd5bba5f80267e4ca4e))

### Performance

- Optimize update size display ([1518242](https://github.com/Wesley-Young/Cecilia/commit/151824253455832339b110bcab67e421ef221f46))

### Improvements & Refactors

- Refine account view ([c1140e9](https://github.com/Wesley-Young/Cecilia/commit/c1140e9ba1299febf01f787a5ea4ef5eaa0742de))

### Other Changes

- Detect url in group announcement ([4457dcc](https://github.com/Wesley-Young/Cecilia/commit/4457dccc8d123ac8c7e9231ed4db6ccaab39f357))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.6.1...v0.7.0

## [v0.6.1] - 2026-12-05

### Features

- Implement profile isolation and switching ([5bf859e](https://github.com/Wesley-Young/Cecilia/commit/5bf859ee24621d76a8f9d8082905aef670ec02ac))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.6.0...v0.6.1

## [v0.6.0] - 2026-12-05

### Features

- Implement prefetch for reaction bar ([2442ccf](https://github.com/Wesley-Young/Cecilia/commit/2442ccf77ca5568673749879db7e5472606f743e))
- Implement configurable proxy for software update ([d1f65e0](https://github.com/Wesley-Young/Cecilia/commit/d1f65e0bb059a8165541ff6fcff61ef49bd34f81))

### Bug Fixes

- Fix local sticky failed message ([2d48545](https://github.com/Wesley-Young/Cecilia/commit/2d4854559783668e44f7224b110008cc7b6c6d64))

### Improvements & Refactors

- Remove GitHub blob preview ([60d1be7](https://github.com/Wesley-Young/Cecilia/commit/60d1be78ae456607b57978c34ad61533d545b98d))
- Make proxy config affect GitHub, Sign API and software update ([f7772fe](https://github.com/Wesley-Young/Cecilia/commit/f7772fe2d77659193234eb566e87484bf4dee1eb))

### Other Changes

- Only show one single github preview ([1a7866f](https://github.com/Wesley-Young/Cecilia/commit/1a7866fe01f03c3847ed5cc37ed5370594ad84af))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.5.0-beta.2...v0.6.0

## [v0.5.0-beta.2] - 2026-12-05

### Features

- Implement prefetch for profile card ([d50163c](https://github.com/Wesley-Young/Cecilia/commit/d50163cb6ddf9af8c4755ac50eca283907a97390))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.5.0-beta.1...v0.5.0-beta.2

## [v0.5.0-beta.1] - 2026-12-05

### Features

- Implement autoupdate via Velopack ([50ab7cb](https://github.com/Wesley-Young/Cecilia/commit/50ab7cb3c39919a9ba025c9fcc233b397305d56f))
- Implement auto pangu ([0ee2b16](https://github.com/Wesley-Young/Cecilia/commit/0ee2b16c5af365ea982b52915628176e707695e0))

### Bug Fixes

- Fix CSC_SIGN_NAME prefixing ([fb93a4d](https://github.com/Wesley-Young/Cecilia/commit/fb93a4defd4a6cafe0c88d2a0283454ac04b5bb2))
- Fix reaction bar state protecting ([555c21f](https://github.com/Wesley-Young/Cecilia/commit/555c21f6fe683e90c93d4150bb301c2a66359826))
- Fix custom face caching ([cfb13cd](https://github.com/Wesley-Young/Cecilia/commit/cfb13cdcea599b98174426e18cf442a570f9b6ce))

### Improvements & Refactors

- Use `entitlements` suffix ([294ee9f](https://github.com/Wesley-Young/Cecilia/commit/294ee9fb5e037fc00c8b489397be9e4ee544d481))
- Refine toolbox feature description ([4d5652a](https://github.com/Wesley-Young/Cecilia/commit/4d5652a71aa178c25348ca8ce192b4eb7145f6dd))

### Other Changes

- Normalize remote image url to https:// ([0125e1c](https://github.com/Wesley-Young/Cecilia/commit/0125e1c91a6843843dfe4ed4f2324aa16f3d924e))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.5.0...v0.5.0-beta.1

## [v0.5.0] - 2026-12-04

### Features

- Implement quick reaction strip ([1002e55](https://github.com/Wesley-Young/Cecilia/commit/1002e552779824092b6ace3cbbf8b2454b3ebb8e))
- Implement GitHub inline preview ([0859632](https://github.com/Wesley-Young/Cecilia/commit/085963250b0b4335d3a81f24e26d477a2a891d7c))
- Implement face reaction ([f121320](https://github.com/Wesley-Young/Cecilia/commit/f1213201ed9c4b83f8db6616e85dffec508dd543))

### Bug Fixes

- Fix pasting images to another conversation ([931c56b](https://github.com/Wesley-Young/Cecilia/commit/931c56b0b6cb5d52c97c074428df152aa3fb4c85))
- Fix conversation preview after updating message ([34581aa](https://github.com/Wesley-Young/Cecilia/commit/34581aaa5cb9f3a4befc822f4f14a1c1c3403a5f))

### Improvements & Refactors

- Make super face picker more compact ([4ae0dec](https://github.com/Wesley-Young/Cecilia/commit/4ae0dec52a1562ec6b903bc82b38499c96761778))
- Make chat button clickable to scroll to unread conversation ([5b3a1c9](https://github.com/Wesley-Young/Cecilia/commit/5b3a1c9d7a10c45de654b959af30fe8ff840ef7b))
- Replace Electron with :electron: ([6e95f7c](https://github.com/Wesley-Young/Cecilia/commit/6e95f7ce397c9a4081101bcabdb8f671da50813e))

### Other Changes

- Update acidify core to 1.8.3, fixing group announcement ([847693c](https://github.com/Wesley-Young/Cecilia/commit/847693c51c26c8a38379ba671a0cb5b37a90b1ff))
- Preserve in-memory draft for each conversation ([6486578](https://github.com/Wesley-Young/Cecilia/commit/6486578be2087d037f831bf8b298b3f24073d51e))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.4.0...v0.5.0

## [v0.4.0] - 2026-12-04

### Features

- Implement re-edit for recalled messages ([96a3fc9](https://github.com/Wesley-Young/Cecilia/commit/96a3fc980f677cf8156521eafffa0aba8e43137e))
- Implement message repeating (+1) ([8f9d8fe](https://github.com/Wesley-Young/Cecilia/commit/8f9d8fec11af2707040adec719e36cd6b1dfeeac))
- Implement immediate feedback and progress for img drag'n'drop ([e0b07f2](https://github.com/Wesley-Young/Cecilia/commit/e0b07f2ee8dd32348b1b538f6880036cda260e5d))
- Implement LightApp rendering ([a6484de](https://github.com/Wesley-Young/Cecilia/commit/a6484dea327ef80531bd75ec24a6e19ec8ae8cd3))
- Add bot icon to bot accounts ([385fc8c](https://github.com/Wesley-Young/Cecilia/commit/385fc8ca3d12c371e4747b7207f6eb39bfd10e14))
- Implement group announcement display ([9d1f534](https://github.com/Wesley-Young/Cecilia/commit/9d1f53442c56c76f474e2484da08a01f557678de))
- Implement configurable color mode, fix contrast at dark mode ([b182ff0](https://github.com/Wesley-Young/Cecilia/commit/b182ff041c7a827ec7a7e46e8bff1c4a2f8cf933))
- Implement rich text copyboard ([80481db](https://github.com/Wesley-Young/Cecilia/commit/80481dbef856785607f448b1d684b7c650494ea5))
- Implement inline face menu ([166af7d](https://github.com/Wesley-Young/Cecilia/commit/166af7d8c2d094de31258b56a9224069e8ea75b6))
- Implement custom face picker ([1a92e20](https://github.com/Wesley-Young/Cecilia/commit/1a92e20a3da1c905e7001db519828d9d16e5c8a2))
- Implement super face picker ([d14ac71](https://github.com/Wesley-Young/Cecilia/commit/d14ac716b32ac373bc57404ff8150875c71c3f09))
- Implement face sending ([5c1611e](https://github.com/Wesley-Young/Cecilia/commit/5c1611e876e323955147040cd3368dd881c5f33a))
- Implement group file viewing and downloading ([2f4cdeb](https://github.com/Wesley-Young/Cecilia/commit/2f4cdebc415a63b54ada8cbb0ab30d337e4bff11))
- Implement system tray ([fcb859b](https://github.com/Wesley-Young/Cecilia/commit/fcb859bf330a73183c05e68e053b5f360832ef7d))
- Add logo to README ([c15d027](https://github.com/Wesley-Young/Cecilia/commit/c15d0277c6ff41ef93ef48705600403cc86715b4))

### Improvements & Refactors

- Use different size for inline and independent faces ([8920b3c](https://github.com/Wesley-Young/Cecilia/commit/8920b3cb437135f437ffe24fc08bf3ffe79414ca))

### Other Changes

- No longer display recall button after 2min ([3acd2c8](https://github.com/Wesley-Young/Cecilia/commit/3acd2c817297185f5783695a45d74976df5f80c8))
- Detect and make link clickable ([a9bf31e](https://github.com/Wesley-Young/Cecilia/commit/a9bf31ea0e4a17bb6a9bdfa0fa85f824f168925e))
- Preserve sub type when dragging or copying ([ec6f7bd](https://github.com/Wesley-Young/Cecilia/commit/ec6f7bd9e9e2476636bd0d8447c44c7d30b1e838))
- Hide member count label when wide enough ([ebfea0a](https://github.com/Wesley-Young/Cecilia/commit/ebfea0ad5872f493ed0c72adc3f5fcb3bb027ebe))
- Improve recent face limit ([d003a17](https://github.com/Wesley-Young/Cecilia/commit/d003a17cb56e29034fe5871292767ddb39884d33))
- Disable HDR by default ([3a40a59](https://github.com/Wesley-Young/Cecilia/commit/3a40a5911f27fc735dbfd8f2052db5fffaa40016))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.3.0...v0.4.0

## [v0.3.0] - 2026-12-03

### Features

- Implement SILK decoding and playback ([278f913](https://github.com/Wesley-Young/Cecilia/commit/278f9136ba294245f45a25ef54040b8db7e19734))
- Implement Lottie rendering ([27be2c0](https://github.com/Wesley-Young/Cecilia/commit/27be2c01841f0bf4a9c790b4beefba72a25932a2))
- Implement APNG face rendering and cacheing ([0886f78](https://github.com/Wesley-Young/Cecilia/commit/0886f787955c914cbbece9661676e579b5790ac2))
- Implement custom window control for Windows ([773b650](https://github.com/Wesley-Young/Cecilia/commit/773b650614a1e106a0710eee6fd17dd834f3aa8d))
- Implement DND sync and display ([835ae85](https://github.com/Wesley-Young/Cecilia/commit/835ae8588e781db8d7b495b1f548641627457dcd))
- Add mention self feature ([ff3e3b4](https://github.com/Wesley-Young/Cecilia/commit/ff3e3b4915a876e3cfa4bc2575b0085803936c53))

### Bug Fixes

- Fix highlight on continuous bubbles ([a088b5f](https://github.com/Wesley-Young/Cecilia/commit/a088b5f11c2e98c55244e3f74f9227304a74b740))

### Improvements & Refactors

- Use static picture when window loses focus ([de4e492](https://github.com/Wesley-Young/Cecilia/commit/de4e4921b9f2068a2ef4d9c5223c3574099f77db))
- Make sidebar header mode selectable ([9197e74](https://github.com/Wesley-Young/Cecilia/commit/9197e743f75b5a1afd35c290c262c93aae696dee))
- Use acidify-core 1.8.0; listen to group title grant and refresh UI ([3f08674](https://github.com/Wesley-Young/Cecilia/commit/3f086742039ec1ce676a340df0e58167c0f66239))

### Other Changes

- Reduce gap between reply and text in composer ([7062583](https://github.com/Wesley-Young/Cecilia/commit/706258364601a58b04a07faf04198824b63d1c36))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.2.0...v0.3.0

## [v0.2.0] - 2026-12-01

### Features

- Implement instant cache refresh and ui update ([300fd8c](https://github.com/Wesley-Young/Cecilia/commit/300fd8c5c042c2b56c316bf93c371fa9023e4075))
- Implement image view navigation ([181b8dd](https://github.com/Wesley-Young/Cecilia/commit/181b8dd2395e733256730abeb68c44bad88bf89b))
- Add searching bar to conversation view ([f2b01e7](https://github.com/Wesley-Young/Cecilia/commit/f2b01e774db20920c819d33d5edd209d57f25df4))
- Implement file downloading ([6462cbe](https://github.com/Wesley-Young/Cecilia/commit/6462cbe23e8535b8662fecc2523c5e75d3e541da))
- Implement appearance customization ([846d96c](https://github.com/Wesley-Young/Cecilia/commit/846d96c9cb0e598b3b25ce828243a98f489fed5c))
- Implement colored member badge ([c16aefc](https://github.com/Wesley-Young/Cecilia/commit/c16aefce349eb446d7650ec40e5d8c2033206bf8))

### Bug Fixes

- Fix new message scrolling ([5e89c77](https://github.com/Wesley-Young/Cecilia/commit/5e89c77647613e4ded3b75bed87c50de40c02e0a))

### Improvements & Refactors

- Make eyes in initial app logo follow the pointer ([6d8e5a9](https://github.com/Wesley-Young/Cecilia/commit/6d8e5a91ae308b5a0c72abe17664cc960269b112))
- Shrink sticker scale ([657f93f](https://github.com/Wesley-Young/Cecilia/commit/657f93fa44922eb321815e66c91392325529f02b))

### Other Changes

- Redesign pre-login main view ([abe2d92](https://github.com/Wesley-Young/Cecilia/commit/abe2d923a6e76f5a06c197c59fe18adc28d4b8f7))
- Restore conversation after closing on macOS ([e9504f5](https://github.com/Wesley-Young/Cecilia/commit/e9504f55abcec19ed30e44536c0f843128a19dfc))
- Detect Esc for cancelling reply ([b82a868](https://github.com/Wesley-Young/Cecilia/commit/b82a868f2a26ef82e0211c90eef5e4281a7b2ade))
- Mix friend and group searching results in contact list ([e85040f](https://github.com/Wesley-Young/Cecilia/commit/e85040ff551aaa968234ca1493321a0a43f2098a))
- Bump @acidify/core version to 1.7.3 ([79d6cc2](https://github.com/Wesley-Young/Cecilia/commit/79d6cc26e42c89be5caa6347776aa56dfa50f72d))

**Full Changelog**: https://github.com/Wesley-Young/Cecilia/compare/v0.1.0...v0.2.0

## [v0.1.0] - 2026-12-01

### Features

- Implement send message hot key ([156df13](https://github.com/Wesley-Young/Cecilia/commit/156df133c9347d4ea302b580131603b290481750))
- Implement message recalling and recall logging ([49a84ed](https://github.com/Wesley-Young/Cecilia/commit/49a84edc9ac88af1f19654e539335870e48c07ac))
- Implement bubble copying and menu ([3176b9a](https://github.com/Wesley-Young/Cecilia/commit/3176b9a677c2ce56ce37098c320ba687ee706ef7))
- Implement forward card and forward messages ([3674a1b](https://github.com/Wesley-Young/Cecilia/commit/3674a1b0545b1d2341e6f302137b5ba46d68dd8d))
- Add hyperlink for backing project, acidify ([a615c48](https://github.com/Wesley-Young/Cecilia/commit/a615c48b975e8bdbc02d4964d25c9a3e5c0a67ef))
- Implement settings panel ([0a3b7e8](https://github.com/Wesley-Young/Cecilia/commit/0a3b7e8f4456ef41b0671607e73e170f663f0625))
- Implement contact list ([c3094cd](https://github.com/Wesley-Young/Cecilia/commit/c3094cd570895794ecd82b8a260994c84506a59a))
- Add debounce to contact list ([9e985e6](https://github.com/Wesley-Young/Cecilia/commit/9e985e6166a8daddd943cf452822b415f8778001))
- Implement image dragging ([51da2de](https://github.com/Wesley-Young/Cecilia/commit/51da2de606cd355ffbc21481baaf54e9aafb17a3))
- Implement profile card and menu ([9fc0ff5](https://github.com/Wesley-Young/Cecilia/commit/9fc0ff56216ef14bcc927d41c6494bdf440497ce))
- Implement inline mention sending ([008ff42](https://github.com/Wesley-Young/Cecilia/commit/008ff426256966726d817b2ec4d10f1b13f7cb36))
- Implement group member search by pinyin and uin matching ([0942135](https://github.com/Wesley-Young/Cecilia/commit/0942135947ad1697143d8b760e8f6cf8f36ecbb8))
- Implement copying picture in the bubble ([713169e](https://github.com/Wesley-Young/Cecilia/commit/713169ed0e283e4bae7c2acd1644a565f8312c5b))
- Implement picture sending ([56ad43f](https://github.com/Wesley-Young/Cecilia/commit/56ad43f1d8b7148e24adac7ee8b4f885a58366c8))
- Implement replying ([e4196b9](https://github.com/Wesley-Young/Cecilia/commit/e4196b9432be0e5a46d5117ec195fe115dc3c3c8))
- Show self nickname in group chat ([168abf7](https://github.com/Wesley-Young/Cecilia/commit/168abf7cb9043421b53c60b6dc923e90e771b1f3))
- Introduce padded greytip component ([1d2d2ee](https://github.com/Wesley-Young/Cecilia/commit/1d2d2eefdcee1e96d837ecfc0c0cf19adf8eeca1))
- Implement auto scroll and new message enter keyframe ([8f2d590](https://github.com/Wesley-Young/Cecilia/commit/8f2d59030cd0845038560667db414fb1f2c1c0f3))
- Implement friend and group info view; implement member panel ([c1fa67a](https://github.com/Wesley-Young/Cecilia/commit/c1fa67ac36ecd14fe10cdc4b6c07b7577ac157ee))
- Show group info in the title bar ([be7e86c](https://github.com/Wesley-Young/Cecilia/commit/be7e86c4a012eb448ef3628b4524c22c010dfdab))
- Implement image rendering & previewing ([9f08128](https://github.com/Wesley-Young/Cecilia/commit/9f081284be3ecb5d3c55ec8b7b3ce8f68f3d7141))
- Show the quoted sender's name in reply quotes ([c5a4063](https://github.com/Wesley-Young/Cecilia/commit/c5a4063cbf25e24a8c720a07cf9e8f3de8b99863))
- Implement session reset; fix message send collision ([3ee5d5d](https://github.com/Wesley-Young/Cecilia/commit/3ee5d5dcaefafb706c7d73dc81d7fe93b261c679))

### Bug Fixes

- Prevent database collision when sending private msg to self ([d2944b5](https://github.com/Wesley-Young/Cecilia/commit/d2944b5ffdd187a65fb20d7b2eaac67c7e84c83c))
- Fix logic for logging in & out ([2f2a428](https://github.com/Wesley-Young/Cecilia/commit/2f2a4289a71efdbab8617a930d5a1374a5a6f519))
- Fix progress ring that takes up bubble width ([f563913](https://github.com/Wesley-Young/Cecilia/commit/f563913c6c9af4d77107d8205be942235de49b2e))
- Fix profile card height overflow ([3bb26df](https://github.com/Wesley-Young/Cecilia/commit/3bb26df7ef73f28f46625b03fbc99617f605669f))

### Improvements & Refactors

- Use workspace TS version in config ([6ed6bd8](https://github.com/Wesley-Young/Cecilia/commit/6ed6bd88584380160380015606394521039878cb))
- Remove the additional space after mention ([feec960](https://github.com/Wesley-Young/Cecilia/commit/feec960f0435e929b46ccf86de748a228d00ec07))
- Use LexicalExtensionComposer instead ([bf3157d](https://github.com/Wesley-Young/Cecilia/commit/bf3157da364dd50df9d3319afdf25d8ec7db1662))
- Make reply segment scroll with text ([3ab7299](https://github.com/Wesley-Young/Cecilia/commit/3ab72998365226a22dcd1595565de20f9e80e920))
- Make member chip bg differ at different widths ([9a4cd7b](https://github.com/Wesley-Young/Cecilia/commit/9a4cd7b53b3bf2af24147486ee6d88b33140c8cd))
- Simplify displayed info ([ad52021](https://github.com/Wesley-Young/Cecilia/commit/ad52021928a34f373e96f3136ffadde64f524ca3))
- Refactor message area into composer view ([41a9f33](https://github.com/Wesley-Young/Cecilia/commit/41a9f3378f6497a283e0ad06487006fdae906b23))
- Keep conversation rows the same height with unread badges ([b105b63](https://github.com/Wesley-Young/Cecilia/commit/b105b63cdf648b2a10f40baff5d86bd589225b50))

### Other Changes

- Prepared for release ([4a1033c](https://github.com/Wesley-Young/Cecilia/commit/4a1033c7a0931a062aada7486a40cc6d6c592ea6))
- Brand the project ([6675276](https://github.com/Wesley-Young/Cecilia/commit/66752767c30c48dd2aae25ea7d5c37e2c564652a))
- Elegant shutting down on SIGINT ([5db3b17](https://github.com/Wesley-Young/Cecilia/commit/5db3b1715f7591ccffbc3af5d3d07950a97d5dd3))
- Force bots to a new category ([13bea75](https://github.com/Wesley-Young/Cecilia/commit/13bea75454b3dc907d954b37f232189513dc8123))
- Depend on acidify-core 1.7.2 ([de62170](https://github.com/Wesley-Young/Cecilia/commit/de621709a7fdfc860017911953fe67a60d602910))
- Handle `uin=0` deleted message ([7594478](https://github.com/Wesley-Young/Cecilia/commit/7594478efe6ffb38e85a28d4e9d2a33cfa3950a9))
- Restore member count chip; make member panel closable by clicking outside ([9f78e6a](https://github.com/Wesley-Young/Cecilia/commit/9f78e6abc9293bdb970e537d5f2274d886a2c21e))
- Clamp composer height into 8rem-25vh-16rem ([d564146](https://github.com/Wesley-Young/Cecilia/commit/d56414614dee40ce92f977c20430d7ac113c4d23))
- Limit bubble width ([2fb41d4](https://github.com/Wesley-Young/Cecilia/commit/2fb41d416fe94ce55b8d5f60bcf4f105959eef09))
- Jump to the quoted message from a reply ([f6f173f](https://github.com/Wesley-Young/Cecilia/commit/f6f173f79b0b348755a8f2e9712d204250eec037))
- Join consecutive bubbles from the same sender ([d2b6bda](https://github.com/Wesley-Young/Cecilia/commit/d2b6bda588c7eee4ddd75ba269eb750e26c034bc))
- Merge ohmyswitch's conventions into AGENTS.md ([496680d](https://github.com/Wesley-Young/Cecilia/commit/496680d34826a1e3219582385ad5a253f1d723d2))
- Store account settings in the database ([c78e5da](https://github.com/Wesley-Young/Cecilia/commit/c78e5da1904e68f894ee8d5392a5aa232b8369dd))
- Rebuild as an Electron client on @acidify/core ([977a61e](https://github.com/Wesley-Young/Cecilia/commit/977a61ed2b733fba6e3dc5a3ab72eb13db5ca710))
