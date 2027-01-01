# PA#6 Final demo and individual oral rubric

CSC13114 project milestone — teams of up to 3, one mark for each member. 15% of the course. 100 points.

**When:** Thursday, January 7, 2027, from 08:00, online on Google Meet. The list of teams for each examiner, the expected times and each examiner's Meet link are posted on Classroom. (The sessions first printed here, Thursday, December 24 and Thursday, December 31, in room G202, no longer apply.) Each team has one slot. In your slot, the team runs the final LeeTKOB build through its main flow, presents its LLM workflow from the repository, then the examiners question each member on the team's own code and decisions.

The examiners are this class's teaching assistant and lab instructors. Each examiner marks their own list of teams at their own pace. The list says which examiner your team goes to and roughly when.

**How your mark is made:**
Your team's mark, out of 100 = the final build (60) + your team's LLM workflow (40). The examiners check the build in the demo against the eleven features (The features you must implement), each with its own weight, and your workflow from what you show of your repository (Your team's LLM workflow 40 points).

Your own mark = your team's mark × your factor, at most 100. Your factor comes from the share of the work your team declares for you, capped by your level in the oral (Your mark). The oral has no points of its own.

Before the slot your team hands in `SELF_ASSESSMENT_REPORT.pdf`. The examiners go through it row by row and accept or correct each claim (Self-assessment and honesty adjustment).

(The scoring first published here - build 40 with checks B1-B5 and an explanation of 60 points no longer applies.)

The build starts from the one you handed in with PA#5, and you may keep improving it until your slot: we score the version you demo. PA#3, PA#4 and PA#5 scored its parts one at a time. Here we score the whole product working together, your workflow shows how you built it with your assistant, and the questions find out what each of you can explain about it: your code, your commits, your decisions, your eval and guardrails, your incident, including the parts your assistant wrote and the reasons you kept them. Nothing here asks you to write code, on paper or anywhere else, or to recall it from memory.

## Before your slot

Commit `SELF_ASSESSMENT_REPORT.pdf` to the root of your repository and post the link to that commit on this assignment by Tuesday, January 5, 2027, 22:00, two days before the oral. Use the template attached to this assignment, fill it in and export it to PDF. It has four sections:

1. Who did what: each member's share of the work in percent, adding up to 100 and agreed by the whole team, and what that member built, with the main commits or pull requests. It helps us choose questions about the parts you built, and it sets each member's factor (Your mark).
2. The final build: the points you claim for each feature F1-F11.
3. Your LLM workflow: the points you claim for each row W1.1-W4.3.
4. What does not work yet.

(The `OWNERS.md` asked for in the first version of this rubric no longer applies: section 1 of `SELF_ASSESSMENT_REPORT.pdf` replaces it.)

There are no slides: you present the workflow straight from your repository.

Keep your deployment running until your slot: on the commit tagged `pa5` until the PA#5 marking window ends on December 30 (December 23 no longer applies), and on any later commit you push after that. Your PA#5 walkthrough recording is the fallback if it does not answer (see When the build cannot run).

## What to bring

- The computer the demo runs on, plugged in and on a stable connection, with your repository cloned at the commit you demo, and your tests, the eval and the checker's command line (brief section 6) ready to run. It shares its entire screen in Meet, not a single tab or window.
- Every member on their own computer, signed in to Meet with camera and microphone on, with the repository at the same commit. You share your own entire screen when you are questioned, and any of these computers is the fallback for the demo.
- The deployment already open before your slot starts: one browser window per account, signed in the admin, the TA, two students in that TA's class, and a TA of another class and your observability tools one click away.
- The evidence for your workflow one click away: the commits, the CI runs, `AI-LOG.md` and your instructions file that `SELF_ASSESSMENT_REPORT.pdf` points at.
- Your student ID card, shown to the camera at the start of the slot.

You may start from seed data: the accounts, the classes and other labs. The lab of the demo, its submissions, and everything that happens to them are created in front of us.

## How the slot runs

| Part                             | Time                   | Who                                                                                                                                        |
| -------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Check the build                  | 1 min                  | You open the version endpoint or page footer of your deployment and `git log -1` on the demo computer, screen shared: the commit is pushed |
| Main flow and the other features | about 7 min            | The team, every role; we ask for the features the flow did not show                                                                        |
| Your LLM workflow                | 4 min                  | The team, showing the evidence in the repository; we ask questions as you go                                                               |
| Questions                        | about 2 min per member | The examiners, one member at a time                                                                                                        |

A team of three takes about 18 minutes; a team of two, about 16; a team of one, about 14. Each examiner keeps their own pace, so the times on the list are expected times: join your examiner's Meet at least 15 minutes before your expected time and wait to be let in; teams are called in the order of the list. The examiners may ask questions during the demo and the workflow too; they count toward the level of the member who answers. Your teammates stay on camera and stay quiet while a member answers.

## The features you must implement

These are the features of LeeTKOB that your build must have. They come from the scope in section 4 of the brief and from the criteria of PA#3, PA#4 and PA#5 named after each one; the Rules column names the rules that apply to it. In the slot, the main flow below shows most of them; we then ask for any feature the flow did not show. The last column is the weight of each feature; the eleven add up to 60.

| #   | Feature                                                              | Who                | What must work                                                                                                                                                                                                                                           | Rules     | Points |
| --- | -------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------ |
| F1  | Accounts, roles and classes (brief 4.1; PA#3 1)                      | Admin, TA, Student | Accounts for the three roles; TAs belong to classes and each lab belongs to a class; each role sees only its own screens. A TA of another class cannot see a lab or its review queue.                                                                    | T1        | 4      |
| F2  | A lab with tests and constraints (PA#3 1; PA#5 2)                    | TA                 | A lab in the TA's own class: its statement, its tests, and its constraints, each with the deduction the TA chose, one decided by a hard rule ("Do not use...") and one for the model.                                                                    | T1        | 4      |
| F3  | Submit and judge, in real time (brief 4.2; PA#3 1-2; PA#5 2)         | Student            | A C++ submission goes onto a queue and a separate worker judges it against the TA's tests. The status on the student's page changes from queued to the final result without a reload.                                                                    | Q1        | 7      |
| F4  | The sandbox (brief 5; PA#3 2)                                        | Pipeline           | Compiling and running happen inside the sandbox, and the nine minimums of the brief hold, each with an attack submission in your repository that runs in CI.                                                                                             | M1-M9     | 8      |
| F5  | Hard rules first (brief 3; PA#3 3)                                   | Pipeline           | Ban-list constraints are decided by syntax-aware code. The traps do not fire: the student's own sort, a banned name in a comment or a string, `<algorithm>` included only for `std::swap`. The model is not called for a constraint a hard rule decided. | D1        | 6      |
| F6  | The model judges the semantic constraints (brief 3; PA#3 4)          | Pipeline           | A real model, sent only the statement, the constraints and the code with comments and the student's identity removed, returns pass, violation or unsure for each constraint, with evidence lines. Nothing in its output sets a deduction.                | G5        | 6      |
| F7  | Guardrails on the model's output (brief 3; PA#3 5; PA#4 3)           | Pipeline, TA       | Output that fails the schema, evidence that does not match the code, a timeout, and the cost cap per lab each turn the verdict into unsure, and the TA sees why. An injection submission ends as violation or unsure, never pass.                        | G1-G4     | 6      |
| F8  | The review queue and Publish (brief 3; PA#3 5; PA#4 4)               | TA                 | The queue holds every violation, every unsure and a random 10% of the pass verdicts, each with its evidence and the TA's deduction. The TA reviews them and presses Publish, the only action that makes a deduction visible to a student.                | H1-H3     | 6      |
| F9  | Published marks and appeals (brief 4.4; PA#5 2)                      | Student, then TA   | After Publish, each student reads the mark and the deduction. A student appeals; the TA rejects it with a reason the student sees, or accepts it and the published mark changes.                                                                         | A1-A3     | 4      |
| F10 | The checker command and the eval gate (brief 4.5, 6; PA#3 6; PA#4 1) | Team               | One command line writes the prediction file from a dataset folder, with the model-off switch `MODEL_OFF=1`. A CI job runs the checker on the dev set and your own cases, then `eval.mjs`, and is a required check on main.                               |           | 5      |
| F11 | Logs, metrics and traces (PA#5 3)                                    | Team               | For a submission made in front of us: every log line by one id; its trace from the request through the queue, the sandbox, the hard rules and each model call to the stored verdict; the dashboard; the SLO and its alert.                               |           | 4      |
|     |                                                                      |                    |                                                                                                                                                                                                                                                          | **Total** | **60** |

**The rules, by label.** The rules are part of their feature (The final build): in the slot we try some of those that can be tried on the running build as failure cases, and a rule the screen enforces but the API does not makes its feature Partial.

| Label | Rule                                                                                                                                                                                                                                     | From                      | Tried on the running build                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| T1    | A TA of another class cannot see a lab or its review queue                                                                                                                                                                               | PA#3 criterion 1          | a direct request                                                                                                        |
| Q1    | A submission made while the worker is stopped is judged exactly once after it starts again                                                                                                                                               | PA#3 criterion 2          | stop the worker, submit, start it                                                                                       |
| M1-M9 | The nine sandbox minimums: M1 no network; M2 CPU time; M3 a wall-clock limit that kills the container; M4 memory, swap included; M5 processes; M6 output size; M7 a non-root user; M8 no host mounts and no Docker socket; M9 no secrets | PA#3 criterion 2; brief 5 | an attack submission from your repository                                                                               |
| D1    | Hard rules decide the ban-list constraints, the traps do not fire, and the model is not called for them                                                                                                                                  | PA#3 criterion 3          | a trap submission, then the call log                                                                                    |
| G1-G5 | The five guardrails: G1 schema; G2 evidence; G3 timeout; G4 cost cap per lab; G5 no deduction from the model                                                                                                                             | PA#4 criterion 3          | G4 and G5 (a lab with a low cap, an injection submission); G1-G3 only by their tests, so we do not try them in the slot |
| H1-H3 | The human gate: H1 the sample of passes is random and drawn by the server; H2 Publish is refused by the API while any queued verdict is unreviewed; H3 Publish is refused for a student and for a TA of another class                    | PA#4 criterion 4          | direct requests                                                                                                         |
| A1-A3 | Appeals: A1 refused before publishing; A2 refused on another student's submission; A3 a decision keeps who, when and why                                                                                                                 | PA#5 criterion 2          | on the running build                                                                                                    |

The load test (brief 4.6) is scored in PA#5 only, not in the slot. A behaviour taken from the product owners' FAQ is part of the feature it belongs to.

## The final build — 60 points, for the team

The demo is scored feature by feature, at the levels set out at the end of this section. The demo is also where the questions start.

**The main flow, on your deployment.** It is the walkthrough of PA#5, criterion 2, one lab from creation to an appeal: as a TA, create a lab with tests and two constraints, one that a hard rule decides and one for the model, each with a deduction (the dev-set problem `sort-merge` is fine) → as student 1, submit a compliant solution; as student 2, one that breaks a constraint; watch the judge status change on each student's page → as student 2, try to appeal before the lab is published → as the TA, open the review queue: the verdicts, their evidence lines and your deductions; try Publish while a verdict is unreviewed, then review them and press Publish → as each student, read the mark and the deduction → as student 2, appeal; as the TA, reject it with a reason, or accept it → open the logs and the trace of student 2's submission. We may hand you one more submission to send, for example an injection case. Where the brief is silent, your product follows the product owners' FAQ; name the entries you rely on.

Each account works in its own signed-in window, on the real deployment: when we ask you to reload, the data is still there, and the Network tab shows the requests to your API. Screens, layout, wording and architecture are your team's choice: we look at whether each feature works, not at how it looks.

**Failure cases.** We try some of the rules from the table above, for example: an attack submission from your repository that tries the network or reads the environment (M1, M9); a trap submission whose own sort must not be flagged (D1); an injection submission that asks for pass (G5); Publish with a verdict still unreviewed, sent as a direct request (H2); an appeal before publishing (A1); a screen or endpoint of another role, another class or another student (T1, H3, A2). The server should stop it the way the rule says, with a message or an error that says what went wrong, and after a reload the data should be unchanged - stopped by the server, not only by a hidden button.

**The build you demo.** You may keep fixing and improving your project after PA#5, until your slot: we score the version you demo. Keep the deployment on the commit tagged `pa5` until the PA#5 marking window ends; after that, deploy any later commit you have pushed. Its version endpoint or page footer shows the hash we check. If the build improved after you committed `SELF_ASSESSMENT_REPORT.pdf`, tell us at the start of the slot which rows changed. Your PA#5 mark is not changed by later commits. (The rule first printed here, that only the `pa5` commit is demoed, no longer applies.)

Each feature in the table has a weight; the eleven add up to 60. We score each one at one of three levels:

- **Full:** the whole weight: it works through the real back end, in the role's own signed-in window, and the data is still there after a reload.
- **Partial:** half the weight: part of what the table describes is missing; or it works only after a restart or a second try; or it shows only in the recording.
- **None:** 0: missing, or faked (a state set in the front end, the mock instead of the API, a row edited by hand in the database).

The rules in the last column of the feature table are part of the feature: a rule the screen enforces but the API does not makes that feature Partial.

## Your team's LLM workflow — 40 points

You present the workflow your team used with its assistant to build the project, and for each point you show the evidence in your repository at the commit you demo, on the shared screen: a commit, a file and line, a test run, a CI run, an `AI-LOG.md` entry. There are no slides: you present from the repository. Nothing is run with the assistant in the slot. We score whether what you present matches the evidence; PA#5 is not marked again.

### W1. One real change, through the whole workflow (16)

Choose one real change from your history (a feature or a bug fix) and show how it went through your workflow. The examiners may ask about another change from `git log`.

| #    | What you show                                                                                                                         | Full | Partial                                              | None |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------- | ---- |
| W1.1 | The brief you gave the assistant: the goal, the constraints (files it may touch, tests it must not edit) and how you knew it was done | 4    | 2: the goal only, or told from memory with no record | 0    |
| W1.2 | The commit before the handoff, so that `git diff` isolates what the assistant changed                                                 | 2    |                                                      | 0    |
| W1.3 | The check that ran after the assistant's change (tests, CI, a script) and its result                                                  | 4    | 2: said to have run, with no trace                   | 0    |
| W1.4 | What you changed or rejected in the assistant's code, and why, with the commit                                                        | 4    | 2: in general terms, nothing to point at             | 0    |
| W1.5 | The `AI-LOG.md` entry for this change (Changed / Rejected), matching the commits                                                      | 2    | 1: there, but it does not match the commits          | 0    |

### W2. Checks that catch the assistant (12)

| #    | What you show                                                                                                            | Full | Partial                                    | None |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------ | ---- |
| W2.1 | The test run of the commit you demo (a CI run or a saved log), green or which tests are red and why                      | 4    | 2: runs, with red tests you cannot explain | 0    |
| W2.2 | One time a check went red because of the assistant, and the commit that fixed it                                         | 4    | 2: told, with no trace                     | 0    |
| W2.3 | How you stop the assistant editing the tests to make them pass: a rule, a diff check, a CI step, or a time you caught it | 4    | 2: a rule that nothing checks              | 0    |

### W3. Your instructions to the assistant (6)

| #    | What you show                                                                                                                                    | Full | Partial                         | None |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------- | ---- |
| W3.1 | Your instructions file (`CLAUDE.md`, a rules file, a brief template), specific to this project: stack, ports, business rules, files not to touch | 2    | 1: a generic template           | 0    |
| W3.2 | A change to that file after an incident, with the commit                                                                                         | 2    |                                 | 0    |
| W3.3 | One line in that file that prevented a later mistake                                                                                             | 2    | 1: told, without the later case | 0    |

### W4. Decisions you kept for yourselves (6)

| #    | What you show                                                                                                                       | Full | Partial                          | None |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------- | ---- |
| W4.1 | Real Changed / Rejected lines in `AI-LOG.md`, matching commits                                                                      | 2    | 1: general, not matching commits | 0    |
| W4.2 | One human gate: a part the assistant was not allowed to decide (roles, a database migration, payment, secrets), and who approved it | 2    | 1: told, with no trace           | 0    |
| W4.3 | One task you chose not to give the assistant (`Tool: none`), and why                                                                | 2    | 1                                | 0    |

## Your mark: your team's mark × your factor

Your factor = min(1.2, n × c / 100, the cap of your oral level), and your mark = min(100, team mark × your factor), where n is the number of members and c the share, in percent, that section 1 of your `SELF_ASSESSMENT_REPORT.pdf` declares for you.

- A share within 5 points of an equal split (100 / n) counts as an equal split.
- A member who did an equal part keeps the team's mark; a member who did less gets less, in proportion; a member who did more gets up to 20% more.
- A member who does not agree with section 1 emails the lecturer before the hand-in deadline, with the split they think is right. The examiners ask the team about it in the slot and decide.
- The examiners compare the shares with your commit history, your logs and your answers, and correct a share the evidence contradicts, with the reason written down.

## Your oral level

The examiners question each member on the team's own code and decisions - your commits, your teammates' code, lines your assistant wrote, your workflow - and place each member at one level. The oral has no points: your level caps your factor.

| Level | What it looks like                                                                                                                  | Cap  |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------- | ---- |
| A     | Explains correctly what the code they are asked about does, why it is there and how it was checked, and handles follow-up questions | 1.2  |
| B     | Right about what the code does, but not always why or how it was checked, or gets there after a hint                                | 1.0  |
| C     | Part of the answers is wrong, or code is read aloud rather than explained                                                           | 0.75 |
| D     | Can explain little of the team's code, their own commits included                                                                   | 0.5  |
| E     | Cannot say what code they committed does, or absent without an accepted reason                                                      | 0    |

A team that declares an equal split to cover a member who did nothing does not protect them: a member at level E gets 0.

Examples, team mark 80, team of three:

| Shares declared | Levels | Factors       | Marks    |
| --------------- | ------ | ------------- | -------- |
| 33/33/34        | A/B/E  | 1/1/0         | 80/80/0  |
| 45/40/15        | A/A/B  | 1.2/1.2/0.45  | 96/96/36 |
| 45/40/15        | A/C/B  | 1.2/0.75/0.45 | 96/60/36 |

## What you may be asked about

Anything in your team's repository and your team's decisions - not lecture theory; that is what the exam is for. Your answers set your oral level. The examiners choose the questions, how many, and which part of the system each member is asked about. They prepare from your repository, its `git log`, `AI-LOG.md`, the post-mortem and `SELF_ASSESSMENT_REPORT.pdf`, and they may ask follow-ups on anything you say or anything the demo or the workflow showed. Each member gets different questions.

| Area | What the questions are about     |
| ---- | -------------------------------- |
| A    | Read your code                   |
| B    | Why your team decided it         |
| C    | How you know it works            |
| D    | The LLM feature on a given input |

The examples under each area show the kind of question; they are not a fixed list, and a member is not necessarily asked about every area.

### A. Read your code

We point at a commit, a diff or a few lines you built, or a line the demo just ran, and ask what they do.

- What does this line do, and what breaks if we delete it?
- This commit changed the retry of the judge worker. What did it do before?
- Walk one submission from the upload to the review queue: which file handles each step?

A strong answer says what the code does, not what it was meant to do, and what would break without it.

### B. Why your team decided it

A decision your repository shows, and the alternative you did not take.

- Your own containers or Judge0: why, and what does your choice cost you?
- How do real-time results reach the browser? What else did you consider?
- Your endpoint contract returns this status for this error. Why this one, and what does a client do with it?
- Which product owners' FAQ answer did you rely on here, and what would you have built without it?

A strong answer names the alternative you actually considered, gives a reason with a fact from your own system (a number, a limit, an incident), and says what the choice costs or what would make you change it. "It is popular" or "it is faster", with nothing measured, is weaker. "The assistant chose it" is weaker still.

### C. How you know it works

On a part you built, on a step of the demo, or on the incident in your post-mortem.

- Which test, check, eval case, CI run or log line shows that this works? Show it.
- What did your assistant get wrong in this part, and what caught it? (Your `AI-LOG.md` and commits are the starting point.)
- In your incident, which signal came first, and which log line or trace led you to the cause?

A strong answer points at the exact check and shows it running or its CI run, says what mistake it would catch, and retraces the incident from detection to cause with the actual logs or traces. "We tried it and it worked" or "CI is green", without saying what CI checks for this part, is a weak answer.

### D. The LLM feature on a given input

The examiners may give you an input file: an Accepted C++ submission and the lab's constraints. You may read your code first. Then:

1. Say what your system will do with it: which hard rule fires, whether the model is called and for which constraint, the verdict and its evidence lines, which guardrail applies, whether it lands in the review queue, and what the TA must do before marks are published.
2. Run it through your checker's command line.
3. Explain any difference between what you said and what happened.

Follow-ups: Why does the human gate sit at Publish and not on every verdict? Who pays if this verdict is wrong after publishing, and how much?

A strong answer matches the run, or explains the difference from the code; says why the gate sits where it does and not elsewhere; and says who pays when this verdict is wrong. "A human checks everything" is not a reason for where the gate sits.

If the examiners give you an input, the run uses your model key, once.

A step of the demo that failed is scored in the build, not in your level; your explanation of why it failed counts toward your level.

## How you answer

- You may open any file, search, run `git log`, `git blame` and `git diff`, run the tests, the eval and the checker, and open your deployment and dashboards.
- The assistant stays closed during your turn: what we assess is your own explanation of the system, which is the one thing the syllabus keeps supervised. Everything else on your computer stays open, and you share your entire screen.
- Ask us to repeat or rephrase a question at any time.
- "I don't know, but this is where I would look", followed by looking and finding it, is a real answer and counts toward your level. A confident guess does not.
- Nobody asks you to write code, from memory or on paper. If a question asks what you would change, say it and point at the line.
- Teammates do not answer for you. An answer from a teammate counts for nothing, and you get a different question instead.

## What we write down

For every team the examiner records, for each row of your `SELF_ASSESSMENT_REPORT.pdf` (each feature and each workflow row), the points you claimed, the points accepted, and the reason for every correction; for every member, what was asked (the file, line, commit or log entry), the oral level, the reason for it, and the share used for the factor. That sheet is the record of your oral. Your result email gives your mark, your team's mark and those reasons.

Questions about your mark: reply to the result email within 7 days. We answer from the sheet.

## Absence, lateness, and when the build cannot run

A team that is not ready when its slot is called moves to the end of that session's list, once.

A member not present for the team's slot is placed at level E, and so scores 0, unless they send a documented reason (a medical certificate, or a clash on the official exam timetable) before the slot or within 2 working days after it. They then get one new slot and are questioned in that slot; their mark uses the team's mark from the team's slot.

When the build cannot run:

1. If the demo computer or its connection fails, another member shares their screen, signed in the same way.
2. If the deployment does not answer within 3 minutes (a cold start counts), the workflow and the questions go ahead on time (we read the code on a member's shared screen), and the team gets one retry at the end of the same session, on the deployment or on a member's computer.
3. If the retry fails too, we play your PA#5 walkthrough recording: a feature that the recording shows but the build could not run scores Partial, and one it does not show scores None. The workflow is scored from your repository as usual.

## What the oral does not change

The syllabus says that any part of the project that a student cannot explain earns no marks, even if it works. In this course that rule works through this mark: what you cannot explain lowers your oral level, and with it your factor. Your team's PA#2 - PA#5 marks and your team's PA#6 mark do not change because of the questions.

The product owners are examined the same way, on the same scale, as every other team.

## Self-assessment and honesty adjustment

Your team hands in one `SELF_ASSESSMENT_REPORT.pdf`, using the template attached to the PA#6 Assignment: (1) who did what, with the shares; (2) the points you claim for each feature; (3) the points you claim for each workflow row; (4) what does not work yet.

The examiners open it at the start of your slot and go through it row by row: they accept each claim you can show, and correct the ones you cannot, with the reason written down. A row you cannot show in the slot counts as claimed and not done.

The course's honesty adjustment applies to the team mark. The gap is team total you claim - team mark:

| Gap                             | Adjustment                                |
| ------------------------------- | ----------------------------------------- |
| within ±10                      | none                                      |
| +11 to +20                      | -3                                        |
| +21 to +30                      | -6                                        |
| more than +30                   | -10                                       |
| -21 or worse                    | -3                                        |
| no `SELF_ASSESSMENT_REPORT.pdf` | -10, and the team's shares count as equal |

The adjustment never takes the team mark below 0.

There is no zip and no total in a file name for PA#6. The product owners' bonus (brief, top) is added separately and is not part of this rubric.

## How the 100 becomes your course mark

PA#6 is 15% of the course: mark / 100 × 15. For a team mark of 78 (build 48 + workflow 30), shares 40/40/20 and levels A/B/C the three members have 93.6, 78 and 46.8, and earn 14.0, 11.7 and 7.0 of the 15 percentage points (1.40, 1.17 and 0.70 on the 10-point scale).

## Notes

- Same team as PA#5.
- Prepare by reading your own repository: your commits, the `AI-LOG.md` entries for your part, the post-mortem, and the code of the main flow, your teammates' parts too. Rehearse the demo once from a cold start, on the deployment and the computer you will use, sharing your entire screen in a Meet call, and rehearse the workflow from the evidence your `SELF_ASSESSMENT_REPORT.pdf` points at.
- Commit under your own name during the semester. Questions about your commits start from `git log --author`, and commits under a teammate's name are their questions, not yours.
- A question on a line your assistant wrote is a normal question: the code in your repository is your team's code.
