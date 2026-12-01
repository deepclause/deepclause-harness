---
name: image-understanding
description: Attach one workspace image and answer a focused question about it with the active model.
---
# Image understanding

Workflow **Image understanding** attaches one workspace image to the model
memory (`read_media/2` + `attach_media/1`) and runs an ordinary typed `task/2`
about it.

- Inputs: `File` (png, jpg, jpeg, gif, webp, svg), `Question`, optional `Detail`.
- Outputs: `Answer`, and `Notes` naming the attached file and MIME type.
- The active model must accept images; a text-only model fails with the
  provider's error rather than guessing.
- The prompt forbids inventing objects, numbers or text that are not visible and
  asks the model to say when something is unreadable.
- No network. Paths are workspace-relative, traversal and absolute paths are
  refused, and the host applies its normal media size limits.

Typical questions: “What does this chart show?”, “Extract all visible text”,
“Describe the UI and any accessibility problems”, “What changed between these
two screenshots?” (run it twice), “Is anything in this photo unsafe?”.
