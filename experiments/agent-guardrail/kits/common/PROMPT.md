You are writing one small distributed object in TypeScript. Your folder is DIR. Everything you need is in it.

Read TASK.md, then RULES.md, then KIT.md (and what KIT.md tells you to read). Then write object.ts so that it meets every rule and requirement in TASK.md. Write your own tests in test.ts, run them, and fix what they show. Your object will be checked against the task with many callers, repeated calls, lost and late messages and a crash.
[C only: Then follow EXPLORE.md. It is part of the task.]

- Read and write only inside DIR. Do not look at any other folder of this machine, not even its parent, nor inside node_modules. Do not use the web. Do not start other agents. Do not use git.
- Use `cd DIR && ...` for every command. The machine is busy, so keep test runs short (under a minute), run one thing at a time, and leave nothing running in the background.
- Stop when you are confident that the object is right, or after about 60 tool calls.

At the end answer in at most 12 lines: how your object works, what you tested, and any rule or requirement that you think it may not meet.
