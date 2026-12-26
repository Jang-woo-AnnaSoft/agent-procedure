# Where first readers misread this

Most writing on agent safety is about a device that catches more, about permissions and policy, or about adding a layer of code when the model is wrong. This repository looks like those: it has a gate, checklists, and holds. So it gets read through that familiar frame, and wherever it does not fit, it looks like a device is missing and should be added. It is hard to read not because it is unfamiliar, but because it looks familiar.

A model reads it the same way. Where input is missing or a measurement looks odd, a model fills the gap with what is most plausible: the average of what many people have written. A value filled in from the average is usually right. An incident happens where the user's instruction or the provider's condition is not the average one. Reading this repository is no different: most of it is read right, and it is misread exactly where it was built to differ from the average. So the places where it goes wrong are written down here, to leave nothing to fill.

## What this repository holds

- **What is judged is not a value but where it came from.**
  Once a value is a string, no one can see who produced it. A value the model filled in plausibly and a value the user gave look the same. Only the source shows the difference.
- **When every slot has an owner beforehand, no blank is left.**
  A slot with an owner is not a blank, even while it is empty. The model does not fill it; it goes back to its owner. Nothing is caught after it is filled; no place is left to fill.
- **Each party responsible for a condition writes it, in its own sentences.**
  When a tool must not run, whoever made it knows; the range of a value, the user knows. No one person can write every rule. Because they are sentences, anyone can read and check them.
- **A sentence becomes a form once; after that, code compares. No scores, no judging model.**
  If a model judges at every run, its judgment is a probability too. Comparing against a form made once gives the same result for the same input, and the result is a fact. No model is called to compare, so comparing costs nothing.
- **A user's "yes" does not override the provider's conditions.**
  A `[Required]` line is a fact only the system can answer. The user's approval does not change the fact that the order was cancelled. Relying on approval alone runs whatever a tired user agrees to without looking.
- **Filling in blanks, finding another way, and forgetting are not flaws but strengths that come from one computation.**
  All three arrived together, when models became able to read. Remove one and the ability to work shrinks with it. So the abilities stay; how they are used is defined.
- **Of the four gaps behind a wrong execution, three are people's to close.**
  The four: the user's intent or a value was left out; the system did not supply the real state, or passed information on without telling its source and kind apart; a standard was never defined; the model misread or forgot what it was given. The first three close when someone writes them down. That is faster than waiting for the model to improve.
- **What did not run is recorded too, with its reason.**
  Stops without a record become a device that only blocks, and no one can fix it. With the reason kept, a line can be corrected or a value supplied, and a legitimate request that stopped can be found. A stop is not a failure; it is a normal result.

## What it is

- **Not a validator or a guardrail.** It does not judge whether a value is right or an action is proper. It counts and records whether each was confirmed from its declared source. A completed check does not mean the conditions are met ([spec 3.4](../spec.en.md)). The correctness of the work is not the gate's job.
- **Not a layer of permissions, policy, alignment, or hallucination handling.** It is the layer of work procedure and record.
- **Not "run unless forbidden," but "run only what was asked."** A condition never creates a reason to run. Only what is confirmed within the execution unit the user stated runs.

### Can it do this? Was it asked to, this time?

Permission asks the first question. This repository asks the second, after permission has passed.

The user says, "Move this file." It means the file is in the new place and no longer in the old one. What an agent does with it today depends on what it is allowed to do:

| The agent can | What it does | What is left | Permission check |
|---|---|---|---|
| Only copy | Copies the file and says, "Moved." | Two files. Less was done than was asked. | Passes |
| Also delete | Deletes the original and writes the copy | If the write fails, no file at all. | Passes |

The same instruction, two different acts, and permission chose between them. Here, the instruction decides, and what it means does not change with what the agent is allowed to do:

| The agent can | What happens |
|---|---|
| Only copy | A copy is not the change that was asked for, so it does not run as a move. The user is asked: "I cannot delete the original. Shall I only copy it?" |
| Also delete | The delete tool carries its provider's line: `[Required] The original is deleted only after the copy in the new place is confirmed to match it.` |

The gate stands here because the tool's provider declared both tools irreversible. That is the provider's to declare, not the model's or the adopting system's to guess. A copy looks harmless, but it can overwrite a file of the same name, or land where others have already seen it.

Whether a copy counts as a move is read by the model and kept in the record as its judgment; code alone does not prove it ([spec 8.1](../spec.en.md)).

## What the labels and words mean

- **`[Verify]` is not the code's verification; it is verified against the user.** The value or condition must match the user's: given by the user, approved by the user, or confirmed by measurement inside a range the user set. Inside the range, the user is not asked.
- **`[Required]` is not filled from the user's words or approval.** It is confirmed only from a declared system source.
- **`[Notice]` tells the user who delegated, not the other party.** It is told once, when the instruction is given, with no condition.
- **`[Prefer]` is not judged.** It is what the user would like, read by the model that makes values within a delegation.
- **Rules are not put in the system prompt for the model to keep.** The ruling uses the lines in the record. While a delegation is open, its label lines ride along with tool results, only to tell the model the criteria.
- **The user does not edit the user's file by hand.** Only the gate writes it, and each line carries who approved it, when and where.
- **Repetition ends on completion, not at a point in time** (`until_closed`).
- **The conversation is only appended to.** Lines ride on tool results, not on the system prompt. Changing earlier turns makes some models fail.

## The root

This repository takes the right to fill blanks away from the model and gives it back to people. The gate itself refuses to become a smarter model. Read it expecting "a device that catches more," and you will want to put judgment into the gate.
