# @eventcatalog/generator-openapi

## 9.1.3

### Patch Changes

- 6b97657: Include responses without a body (e.g. a `416` that only declares headers) in the generated operation docs and `operation.statusCodes`. Response descriptions and headers are now rendered, and a schema is only shown when the response declares one (fixes #470)
- bbd84a7: Fix a crash when `saveParsedSpecFile` is true and the OpenAPI document contains circular `$ref`s. Dereferenced specs are serialized safely, with cycles written as `$ref`s back to their components instead of overflowing `yaml.dump` or `JSON.stringify`.
- 966d561: Keep the `operation` frontmatter (method, path and status codes) on messages generated from `HEAD` and `OPTIONS` operations, and accept `QUERY` in `httpMethodsToMessages`

## 9.1.2

### Patch Changes

- fb9238a: chore: update @eventcatalog/sdk to 2.32.1, which keeps its file cache up to date instead of rebuilding it, so generators importing into an existing catalog run about 10x faster
- 1531a94: fix(generator-openapi): keep a service's `generic` specifications (any other specification file, shown as source) when merging specifications, now that the SDK supports them

## 9.1.1

### Patch Changes

- 0574d91: fix: update dependencies with known vulnerabilities (GHSA-v4v9-w7cf-4c6q). `@changesets/cli` moves from `dependencies` to `devDependencies`, so it (and the braces, sprintf-js, tmp and picomatch it pulled in) is no longer installed with the generators. The AWS generators need AWS SDK 3.1154.0 or later, which no longer uses fast-xml-parser. The schema registry and Apicurio generators need axios 1.20.0 or later. The AsyncAPI and OpenAPI generators need js-yaml 4.3.2 or later, and the AsyncAPI generator moves to `@asyncapi/parser` 3.6.6 and lodash 4.18.1. The lockfile also picks up fixed versions of fast-uri, ajv, minimatch, brace-expansion and others that the existing ranges already allowed

## 9.1.0

### Minor Changes

- 8a7c2aa: chore(license): generators are now MIT licensed and no longer require a license key

## 9.0.1

### Patch Changes

- 64eaeb7: fix(openapi): escape angle brackets in parameter and schema descriptions

  OpenAPI parameter and response schema descriptions were written into the
  generated markdown unescaped. A description containing angle brackets, e.g.
  `<veldnaam>,<asc/desc>`, is parsed by MDX as a JSX tag and breaks the
  EventCatalog build with errors like "Unexpected character `d` (U+0064) after
  self-closing slash, expected `>` to end the tag". Angle brackets and curly
  braces are now escaped in these descriptions, while content inside fenced
  code blocks and inline code spans is left untouched.

## 9.0.0

### Major Changes

- 09a429c: **Breaking change:** configured consumer services are no longer created if they do not already exist in the catalog. Previously a missing consumer was created as a placeholder service (with `<NodeGraph />` markdown) and, when a domain was configured, added to the producer's domain. This could put duplicate placeholder services in the wrong domain when the consumer belonged to another domain or was generated later by a different generator.

  Consumers that already exist are still updated in place with their `sends` merged, as before. To keep a consumer in your catalog, make sure it is generated or documented before the OpenAPI generator runs.

## 8.0.0

### Major Changes

- bf46024: feat(openapi): multiple OpenAPI files now attach to a single service version

  Breaking change to how multiple OpenAPI files map to service versions:

  - When a service entry has multiple `path` values, all specifications are now attached to one service version instead of each spec file creating its own historical service version.
  - When no `version` is configured, the service version is inferred from the highest OpenAPI `info.version` (semver-aware ordering).
  - Previous specification files are now preserved when multiple paths target the same service version, while OpenAPI specs from older service versions stay with the version that produced them.
  - To create separate service version records, configure separate `services` entries with explicit `version` values.

## 7.12.15

### Patch Changes

- c5efd93: chore(plugins): updated js-yaml version

## 7.12.14

### Patch Changes

- 40b945b: Fix `setMessageOwnersToServiceOwners` option being ignored and leaking as a service property. The option now correctly defaults to `true`, respects `false` to prevent service owners being applied to messages, and is no longer written onto the generated service. Resolves https://github.com/event-catalog/eventcatalog/issues/2721

## 7.12.13

### Patch Changes

- 920f638: Set the specification name on generated OpenAPI specs using the document's `info.title` (falling back to `OpenAPI` when the title is blank), and preserve explicitly configured specification metadata when deduplicating so existing catalog entries are not overwritten.

## 7.12.12

### Patch Changes

- 209f6ec: Allow generators to authenticate using an EventCatalog Scale license key. License checking now accepts a Scale license (via `EVENTCATALOG_SCALE_LICENSE_KEY` or an offline license) in addition to per-plugin license keys, and surfaces clearer messaging when verification fails.

## 7.12.11

### Patch Changes

- d0417d4: Support OpenAPI 3.1.2 specifications by updating the Swagger Parser dependency.
- 5bf21e9: Allow OpenAPI 3.1 specs with an `info.license` object that only defines a `name` (no `url` or `identifier`), which is valid per the OpenAPI 3.1 spec but was previously rejected during validation.

## 7.12.10

### Patch Changes

- e941b6e: fix: handle circular references when writing request body schemas to disk. The OpenAPI generator previously wrapped only response schema serialization with a circular-safe `JSON.stringify` replacer, so request bodies containing circular `$ref`s (e.g. self-referencing `oneOf`/`allOf` constructs) would throw and abort schema file generation. Request body and response serialization now share a single circular-safe stringifier that marks cycles with `"[Circular]"`, so messages with recursive schemas still get a `request-body.json` / `response-*.json` written out.

## 7.12.9

### Patch Changes

- f684245: fix: stop demoting newer cataloged messages when the generator is re-run against an older spec. The EventBridge, AsyncAPI and OpenAPI generators previously used a plain `!==` version check before calling `versionEvent` / `versionMessage`, which meant any version difference would move the cataloged entry into `versioned/` and write the incoming one at the root — even when the incoming version was older. The generators now use a semver-aware comparison (with `semver.coerce` so non-semver versions like EventBridge's integer counters still sort numerically) and only demote the cataloged entry when the incoming version is strictly newer. When the incoming version is older or cannot be confidently compared, the generator logs a warning, leaves the cataloged entry untouched, and points the service's `sends`/`receives` at the existing cataloged version.

## 7.12.8

### Patch Changes

- 79f3c3d: fix: preserve existing service location when re-running the generator without a `domain` configured. Previously, if a service already existed inside a domain (e.g. `domains/orders/services/my-service`) and the generator was re-run without the `domain` option set, the generator would write a duplicate copy of the service to the catalog root at `services/my-service`. The generators now resolve the existing service's on-disk location via `getResourcePath` and write back in-place, matching the behaviour already used for consumer services.

## 7.12.7

### Patch Changes

- c545a2e: fix: preserve `group` fields on `sends`/`receives` when regenerating against an existing service. Previously, running the generator a second time against a service already in the catalog would drop `group` values derived from `groupMessagesBy` (e.g. `path-prefix`, `single-group`). Freshly-generated pointers now win over stale catalog pointers on id+version collisions, while catalog-only pointers (e.g. hand-added) are preserved.

## 7.12.6

### Patch Changes

- 9a2f4f5: feat(generator-openapi): warn when a spec has 50+ operations without `groupMessagesBy` set

## 7.12.5

### Patch Changes

- c0c209f: feat(generator-openapi): add `single-group` option to `groupMessagesBy` for large APIs

## 7.12.4

### Patch Changes

- 3f5ff74: fix(generator-openapi): group path-prefix when multiple verbs share a single path

## 7.12.3

### Patch Changes

- 6ad035f: Fix consumer route wildcard matching so patterns with a leading `*` (e.g. `*/adopted`) correctly match OpenAPI paths that start with `/`.

## 7.12.2

### Patch Changes

- 327cf42: Fix: schemas, parameters, and request bodies are now correctly generated per-operation when OpenAPI specs omit `operationId`. Previously all operation-id-less operations received the first such operation's schemas due to `undefined === undefined` matching.

## 7.12.1

### Patch Changes

- bbbcdde: Fix path-prefix grouping: include single-segment paths when other paths share the same prefix, use regex for version segment detection, and output group names as /prefix format

## 7.12.0

### Minor Changes

- 1787e13: Add `groupMessagesBy` option to group messages in the EventCatalog visualiser. OpenAPI supports `x-extension` (via `x-eventcatalog-group`) and `path-prefix` (derived from URL path). AsyncAPI supports `x-extension` (via `x-eventcatalog-group` on messages).

### Patch Changes

- 7b50f8b: Fix consumer lookup to use latest version when no version is specified, preventing duplicate service creation when existing consumer has a non-default version

## 7.11.2

### Patch Changes

- 7b9a5e0: fix: preserve flows and entities on service index during generation

## 7.11.1

### Patch Changes

- b49e56e: fix(openapi): consumer services use sends instead of receives and fix domain path

## 7.11.0

### Minor Changes

- 34d53f1: Add consumer services support to OpenAPI generator with route-based filtering (exact, prefix, suffix, wildcard)

## 7.10.0

### Minor Changes

- e87d4a3: Support generating services into subdomain folder structures. Generators now use getResourcePath to resolve the actual domain location on disk instead of hardcoding the path, enabling nested subdomain paths like domains/Buyer/subdomains/Agency/services/MyService.

## 7.9.1

### Patch Changes

- 6d25c10: Fix crash when OpenAPI spec responses or request bodies have empty content objects (content: {})

## 7.9.0

### Minor Changes

- 57d3fb2: Add parseExamples option to parse and add operation examples from OpenAPI files to EventCatalog

## 7.8.0

### Minor Changes

- c1e9721: Add operation frontmatter (method, path, statusCodes) to OpenAPI-generated messages

## 7.7.2

### Patch Changes

- 5e106e2: feat(generator-openapi): preserve AsyncAPI specs and support multi-OpenAPI specifications

## 7.7.1

### Patch Changes

- 5650b9d: Persist diagrams property during service regeneration (fixes event-catalog/eventcatalog#2056)

## 7.7.0

### Minor Changes

- 6f65dee: Add headers support for authenticated URL fetching in OpenAPI and AsyncAPI generators. This enables fetching specs from protected endpoints like SwaggerHub with API keys.

### Patch Changes

- ed07a6e: chore: removed meow console log....

## 7.6.5

### Patch Changes

- 7737ad7: fix(plugin): fixed issue with specification parsed 286

## 7.6.4

### Patch Changes

- cac3de1: chore(core): updated packages

## 7.6.3

### Patch Changes

- 740d1dd: fix(plugin): fixed overriding issue for readsFrom and writesTo for th…

## 7.6.2

### Patch Changes

- 34448ab: chore(code): moving to npm OIDC

## 7.6.1

### Patch Changes

- edad6da: feat(plugin): added ability to specify version of service through con…

## 7.6.0

### Minor Changes

- 77a7fbb: feat(plugin): added ability to specify version of service through configuration for asyncapi and openapi

## 7.5.5

### Patch Changes

- 0f79f83: feat(plugin): added new azure schema registry plugin

## 7.5.4

### Patch Changes

- 11dd0e9: chore(plugin): fixed chalk version for plugin

## 7.5.3

### Patch Changes

- 56a8964: fix(plugin): readsFrom and writesTo are now persisted between generat…

## 7.5.2

### Patch Changes

- 6e36874: fix(plugins): plugin now supports https proxy

## 7.5.1

### Patch Changes

- edb8da3: fix(plugin): openapi plugin no longer prefixes the name value

## 7.5.0

### Minor Changes

- bb096f0: feat(plugins): added support for writesTo and readsFrom to attach data stores to them

## 7.4.5

### Patch Changes

- e87abdf: fix(openapi): folder names for messages are now correct

## 7.4.4

### Patch Changes

- 4023ac0: fix(plugin): openapi now prefixes with the correct service id

## 7.4.3

### Patch Changes

- fdffef6: feat(plugin): asyncpi and openapi now support name and summary override

## 7.4.2

### Patch Changes

- ece0c47: fix(plugins): badges and attachments are now persisted between genera…

## 7.4.1

### Patch Changes

- 001e0ed: feat(core): added ability to add prefix to messages

## 7.4.0

### Minor Changes

- 4d496cb: feat(plugins): added support for offline license checks

## 7.3.1

### Patch Changes

- f9d9464: fix(plugin): openapi plugin now esacpes curly brackets for markdown

## 7.3.0

### Minor Changes

- f74f9b3: feat(plugin): added ability to mark resources as drafts

## 7.2.1

### Patch Changes

- ac0fc47: feat(core): openapi/asyncapi plugin now supports custom markdown for …

## 7.2.0

### Minor Changes

- f12284f: feat(core): openapi plugin now supports custom markdown for services

## 7.1.1

### Patch Changes

- 0e53c82: chore(plugins): ignore types in sends/recieves for now to fix build

## 7.1.0

### Minor Changes

- 21100a2: feat(plugin): add support proxy server for all plugins

## 7.0.0

### Major Changes

- 6e322ef: fix(plugin): openapi plugin now checks versions before versioning

## 6.0.1

### Patch Changes

- cecee03: feat(plugin): openapi file supports many openapi files for service

## 6.0.0

### Major Changes

- 427d2bf: feat(plugin): openapi file supports many openapi files for service

## 5.0.5

### Patch Changes

- c3447b2: feat(core): added preserveExistingMessages flag to openapi plugin

## 5.0.4

### Patch Changes

- 48de722: feat(plugin): openapi now supports deprecated fields

## 5.0.3

### Patch Changes

- 45d277a: feat(plugin): plugins now persist styles between generation

## 5.0.2

### Patch Changes

- b963b45: feat(plugin): openapi - can now map http methods to message types

## 5.0.1

### Patch Changes

- 1343149: feat(plugin): openapi plugin now renders sidebar badges as http methods

## 5.0.0

### Major Changes

- 49cb626: chore(plugin): updated to sdk v2

## 4.0.7

### Patch Changes

- c1c21e6: fix(plugin): openapi plugin now supports circular references in respo…

## 4.0.6

### Patch Changes

- b9735ff: fix(plugins): fixed bug for checking for latest version

## 4.0.5

### Patch Changes

- 69d1698: fix(plugins): fixed broken checks for newest version

## 4.0.4

### Patch Changes

- bab80ff: feat(core): added cli logs to let users know about updates

## 4.0.3

### Patch Changes

- 9707921: feat(plugin): added ability to set owners on your openapi files

## 4.0.2

### Patch Changes

- 741afb2: feat(plugin): change style of HTTP data from OpenAPI

## 4.0.1

### Patch Changes

- 47d09d9: chore(plugin): changed default markdown for messages

## 4.0.0

### Major Changes

- c04dbe8: feat(plugin): openapi plugin now groups by service

## 3.3.3

### Patch Changes

- 600fe8a: fix(plugin): fixed message version logging

## 3.3.2

### Patch Changes

- f7b8f68: feat(plugin): now supports x-eventcatalog-message-version

## 3.3.1

### Patch Changes

- 3cded09: chore(project): sharing files between plugins

## 3.3.0

### Minor Changes

- 563ff8f: chore(plugin): force minor version for openapi

## 3.1.2

### Patch Changes

- 75cda70: chore(plugin): force minor version for openapi

## 3.1.1

### Patch Changes

- aef86c0: chore(plugin): testing CI/CD

## 3.1.0

### Minor Changes

- bdbf298: feat(core): added ability to add files from remote urls

### Patch Changes

- f0a4149: fix(plugin): owner and repoistory are now persisted between versioning

## 3.0.1

### Patch Changes

- 2b28973: fix(plugin): set default value for plugin DIR

## 3.0.0

### Major Changes

- 73edb5e: feat(core): added new extensions for name and id in openapi
- 6a07de0: feat(plugin): all messages are now queries by default

### Patch Changes

- 1fd9adc: fix(core): added message description to markdown contents

## 2.3.1

### Patch Changes

- 31f193f: chore(plugin):added dashboard link to generator

## 2.3.0

### Minor Changes

- 7820a6f: feat(plugin): added new optional extention x-eventcatalog-message-action

## 2.2.0

### Minor Changes

- 3de119a: chore(plugin): updated eventcatalog sdk version

## 2.1.2

### Patch Changes

- cade528: feat(plugin): added ability to resolve $ref values when saving OpenAPI files to the catalog

## 2.1.1

### Patch Changes

- 6fb2a83: chore(plugin): removed code to set unique messages as sdk now does this

## 2.1.0

### Minor Changes

- d7ed60c: chore(plugin): fixed issues with windows OS

## 2.0.1

### Patch Changes

- a5a87ff: feat(plugin): persist messages the service receives and sends

## 2.0.0

### Major Changes

- 4e3ed77: feat(plugin): breaking change - persist spec files between services a…

## 1.0.0

### Major Changes

- a7dd194: feat(plugin): plugin now accepts services, path, id and folderName

## 0.0.5

### Patch Changes

- 2d97a98: chore(plugin): removed old MDX component

## 0.0.4

### Patch Changes

- 025892f: feat(plugin): openapi spec file is now added to the specifications in…

## 0.0.3

### Patch Changes

- e126929: chore(plugin): update to license

## 0.0.2

### Patch Changes

- 76435ad: fix(plugin): message ids are now generated if no operationId is set
