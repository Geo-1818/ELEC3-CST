# AI Slop Comparison Scaffold

This folder is reserved for the team's authentic, unreviewed AI-generated baseline. The existing `index.html` is a reconstructed mock, not the original AI output, so it must not be presented as generated evidence or used as the slop implementation.

## Generation record

- Exact one-line prompt: `TODO(team): paste the one-line prompt`
- Tool and model: `TODO(team): identify the tool and model used`
- Generation date: `TODO(team): enter the date the output was generated`

Generate the baseline with one short prompt, save the untouched implementation as `implementation.mjs` in this folder, and record its actual tool, date, and prompt above. The module must export `validateOrderItems`, `calculateOrderTotals`, and `transitionOrder` with the same call signatures as FishTrack's engineered service so `npm run test:slop` can run equivalent checks. Do not copy the engineered implementation into this folder or revise the generated output before recording it.

The application serves only `public/`; this directory is not mounted as static content. Replace the placeholder comparison screenshots with real captures only after the authentic output is generated.
