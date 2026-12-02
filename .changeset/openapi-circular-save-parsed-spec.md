---
'@eventcatalog/generator-openapi': patch
---

Fix a crash when `saveParsedSpecFile` is true and the OpenAPI document contains circular `$ref`s. Dereferenced specs are serialized safely, with cycles written as `$ref`s back to their components instead of overflowing `yaml.dump` or `JSON.stringify`.
