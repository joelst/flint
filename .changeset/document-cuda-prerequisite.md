---
"flint": patch
---

Document that Windows x64 CUDA acceleration needs a separate CUDA 12 toolkit and cuDNN 9 install, because Foundry Local's CUDA provider no longer bundles them; without them CUDA stays unregistered and CPU variants keep working.
Docs also state that the endpoint has no authentication and correct the log, cache and uninstall locations.
