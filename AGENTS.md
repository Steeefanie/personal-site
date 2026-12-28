# Personal site

- Keep Astro routes and content under `src/`, stable assets in `public/`, and service implementations in `services/`. Preserve existing URLs and check all locales when editing navigation.
- Use `pnpm check` for diagnostics and `pnpm build` for the production build. Verify affected pages and service responses separately.
- For the bead generator, check the file loaded by `services/fuse_bead_api/app.py` and its interface in `runner.py`. A website build alone does not test this service.
- Do not commit local environment files, user uploads, logs or generated site output. Keep deployment separate from documentation changes.
