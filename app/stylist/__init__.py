"""Modular AI garment analysis, outfit styling, planning, and shopping engine.

Package layout:
- ``constants``: Canonical categories, model allowlists, trend/profile metadata,
  packing strategies, and store-link parsing constants.
- ``_dispatch``: Facade-aware call dispatchers that respect ``unittest.mock.patch``
  overrides applied to ``app.ai_stylist``.
- ``providers``: Gemini, OpenAI (ChatGPT), and Claude (Anthropic) HTTP clients,
  error classifiers, model discovery, and API key/feature checks.
- ``garment``: Garment normalization, Local Smart Scan heuristics, vision garment
  scanning, and studio garment photo generation.
- ``outfits``: Weather/occasion/proportion/trend scoring, About Me formatting,
  outfit recommendation, Explore lookbooks, person validation, and virtual try-on.
- ``planning``: Multi-day trip packing, wardrobe addition suggestions, and outfit
  photo matching.
- ``shop_fit``: Prospective store piece fit checks and SSRF-guarded public store
  product URL metadata extraction.
"""
