---
"flint": patch
---

Recheck Providers prepares the CUDA runtime before repairing a CUDA cache that discovery does not list. A missing CUDA 12 directory keeps that provider unavailable and leaves the cache in place.
