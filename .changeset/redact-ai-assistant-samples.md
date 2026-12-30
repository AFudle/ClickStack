---
'@hyperdx/api': patch
---

fix: the AI assistant redacts known secret shapes from the sample values it sends to the AI provider, skips sampling fields with secret-like names, and no longer writes the prompt to the API log. Set `AI_INCLUDE_SAMPLE_VALUES=false` to send only field names and types.
