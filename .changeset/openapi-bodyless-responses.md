---
'@eventcatalog/generator-openapi': patch
---

Include responses without a body (e.g. a `416` that only declares headers) in the generated operation docs and `operation.statusCodes`. Response descriptions and headers are now rendered, and a schema is only shown when the response declares one (fixes #470)
