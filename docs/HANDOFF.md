# Handoff: final push (2026-12-01)

Branch `feat/eyes`. Everything below "Done" is committed. Pick up at "To do", in order.

## Done
- **Glasses HUD** `/glasses`: real Meta glasses clip, Room 215 hologram, obstacle brackets, next-turn arrow, spoken cues (`src/lib/glassesHud.ts`, `src/components/GlassesHud.tsx`). Overlay positions are hand-annotated (labelled on screen).
- **Map from video** (Indoors → Contribute a walk) + **3D floor view**; `/api/eyes` has a `map` mode. `scripts/bake-sample.ts` replaces the hand-annotated detections with a real model run once `AI_GATEWAY_API_KEY` is in `apps/web/.env.local`.
- **Redesign**: "Gulf dusk & mashrabiya" palette (`globals.css` tokens: gulf `#0C2230`, limestone `#F2F4F1`, dune `#E9A93A`), khatam-star eye logo (`src/components/ui/Logo.tsx`, `public/icon.svg`, PNG icons, `docs/brand-mark.png`), global `SiteBar`, new landing page at `/` with the HUD video, route planner moved to **`/routes`**.
- `docs/glasses-hud-demo.mp4` (with voice), `docs/PITCH-SCRIPT.md` (5-min, two speakers).
- Deck slide 9 (Eyes demo) added and PDF re-exported in the previous commit.

## To do
1. **Close PowerPoint without saving**, then `git checkout -- pitch/Baseera-pitch.pptx` (gets the 13-slide deck; your open copy is the old 12-slide one).
2. **Deck refresh** (python-pptx, or by hand in PowerPoint):
   - Recolour: `F3EEE4→F2F4F1`, `E9E2D3→E4E9E6`, `C9C0AE→C0CBC6`, `16181D→0E1A20`, `4B5059→44535B`, `E3A23B→E9A93A`, `0B5C63→0A6466`, `9F3519→A0361A` (replace in `ppt/slides/*.xml` inside the zip).
   - Slides 1 and 13: background `#0C2230`, text limestone, add `docs/brand-mark.png`.
   - Slide 9: embed `docs/glasses-hud-demo.mp4` (Insert → Video) so it plays in the room.
   - Slide 12 "Honest limits": replace "glasses camera uses a phone-camera stand-in" with "the HUD overlay in the demo is hand-placed on a real glasses clip; live mode runs the vision model per frame".
   - Slide 13 links: add `baseera-gules.vercel.app/glasses`.
   - Export PDF over `pitch/Baseera-pitch.pdf`.
3. **Quick check**: `cd apps/web && npm run build` (I verified typecheck + lint, not a production build). Then `npm run dev` and click every nav item.
4. **README**: the Routes link is now `/routes`; update any "open `/`" wording in `README.md` / `docs/SUBMISSION.md` demo script.
5. **Ship**:
   ```
   git checkout main && git merge --no-ff feat/eyes
   git push origin main && git push lancers main
   vercel --prod            # from repo root (project "baseera" is linked)
   ```
   Then check `https://baseera-gules.vercel.app/` and `/glasses` and `/routes`.
6. Optional: add `AI_GATEWAY_API_KEY` in Vercel env (Eyes + planner use Claude via AI Gateway; without it they fall back), then redeploy.

## Notes
- Don't commit `WhatsApp Video ... .mp4` (raw clip with audio; a re-encoded copy is in `public/samples`) or `pitch/~$Baseera-pitch.pptx`.
- Vercel storage is per-instance `/tmp`, so crowdsourced writes on the live site don't persist; say so if asked.
- Windows: use `python -m uvicorn` (App Control), dev server on port 3100, route service on 8000 (`services/route/.venv`).
