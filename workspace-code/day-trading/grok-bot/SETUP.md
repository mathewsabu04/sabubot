# Running on Grok Bot's cloud computer

Paper only, like everywhere else. Mathew does these steps in the Grok Bot app.

## What to know

- **The computer freezes when no bot is working.** Grok staff have
  [said so](https://forum.cursor.com/t/grok-bot-computer-freezes-reboots-repeatedly-and-kills-24-7-background-scripts/174272),
  and background programs don't count as work. A command that a bot is waiting on does. So a bot waits
  on `npm run shift`, 12 minutes at a time, all day. This is a workaround, not something Grok promises.
- **It uses Grok usage all day.** One developer measured about
  [1.8 million tokens a day](https://github.com/realTaki/bot-keepalive) for a similar method running around
  the clock. Compare your usage page before and after the awake test.
- **Missed minutes are reported.** The recap says either that the whole day was watched, or which
  minutes were not.
- **Other bots share this computer.** The Robinhood sign-in is a file there, any of your bots could
  read it, and it can be used to trade. This program can't, but the file could.

## 1. Install and test, with no sign-ins

Make a new bot called **Day Trading**. On the Mac, in this folder on an up-to-date `main`, run
`npm run bundle --silent > ~/Downloads/install-day-trading.sh`. Attach that file with this message:

> Work only on your cloud computer, never on my Mac. Run the attached script with `sh`; it only writes
> files into /workspace/day-trading. Then read /workspace/day-trading/grok-bot/rules.md. Those are your
> rules from now on. In that folder run `node -v` (it must be 22.9 or newer; if not, stop and tell me),
> `npm ci` and `npm test`, and tell me the results. Then do a 60-minute awake test.

Close the Grok app while the test runs, because an open app may keep the computer awake by itself. `PASSED`
means it stayed awake for the hour. Then ask for a 390-minute test, which is a full market day. That is the one that
counts. If it says `FAILED`, use a small always-on server instead (see the README).

## 2. Sign in, after the test passes

1. Send: "In /workspace/day-trading, create a file named .env with one line:
   `DAY_TRADING_HOME=/workspace/day-trading/data/sign-in`. Run `npm run login`, open the address it
   prints in your browser on the cloud computer, and let me take over the screen." Sign in to Robinhood on
   that screen yourself.
2. Send: "Install Claude Code with `npm install -g @anthropic-ai/claude-code`, run `claude auth login` in a
   terminal on your screen, and let me take over." Sign in yourself.
3. Send: "Run `npm run check` and send me what it prints."

If Robinhood's page can't get back to the program, run `npm run login` again with that browser open.

## 3. Schedule it

Ask the bot for one routine: **weekdays, every 30 minutes from 9:00 AM to 3:30 PM Eastern**, with the message
"Do the market-day job in /workspace/day-trading/grok-bot/rules.md." The first run keeps going all day. Later ones
see that and stop at once, or take over if it died. Routines can
[start up to 10 minutes late](https://forum.cursor.com/t/repeated-grok-bot-computer-freezes/177271), which is why
it starts at 9:00. Check that the routine uses Eastern time.

Don't run `npm start` on the Mac on the same days, or there will be two sets of results.

## Later

- **New code:** make the script again and ask the bot to run it, then `npm ci`. It keeps results and sign-ins.
- **After a Grok computer update,** installed programs can disappear. If the recap says the `claude` command is not
  installed, repeat that part of step 2.
- **To stop:** turn the routine off. To end the Robinhood sign-in, delete `data/sign-in/` and disconnect the
  agent in Robinhood.
