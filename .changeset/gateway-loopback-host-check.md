---
"flint": patch
---

The local endpoint on a loopback bind now answers 421 to a request addressed to a non-loopback Host name, so a web page that points its own domain at 127.0.0.1 can no longer read or drive it. On a network-reachable bind a model is loaded on demand only for a caller on this computer addressed by a loopback name.
