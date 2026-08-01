---
tags: [research-run, x-monitoring, ai-infra]
created: 2026-08-01
updated: 2026-08-01
status: partial-coverage
---

# Weekly X Research Intake 2026-08-01

Research-only intake for the [[Nvidia (NVDA)]] and [[AMD (AMD)]] dossiers.
This is not a trade recommendation.

## Coverage

Collected posts dated 2026-07-26 through 2026-08-01 from the standing
driver-filtered roster. The rerun recovered 233 exact-author posts:

| Source | Posts recovered | Coverage note |
| --- | ---: | --- |
| @wallstengine | 4 | Reached prior watermark. |
| @TheTranscript_ | 70 | Partial: X rate-limited before the prior watermark. |
| @jukan05 | 123 | Reached prior watermark. |
| @dnystedt | 1 | Reached prior watermark. |
| @firstadopter | 2 | Reached prior watermark. |
| @dylan522p | 2 | Reached prior watermark. |
| @SKundojjala | 31 | Reached prior watermark. |

The Transcript timeline returned a rate-limit error before its prior watermark,
so this remains a partial weekly scrape. Source watermarks were not advanced.
The other six profiles reached their prior watermarks. Eight decision-relevant,
verified or clearly labeled reported items were appended to
`Dossier Feed!A351:M358`; the remaining raw posts were triaged as duplicate,
opinion, low-signal, or insufficiently verified.

## Verification outcomes

| Date       | Claim                                                                                                                                                                                      | Dossier read                                                                                     | Confidence | Disposition                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-07-30 | Amazon reported AWS revenue growth of 37% year over year, its fastest in 18 quarters, and raised 2026 capital spending to $220B from $200B.                                                | NVDA D1 / AMD A1: another demand-side buyer is expanding; supports the existing demand record.   | Reported   | New but not driver-moving alone; no status change. [AP](https://apnews.com/article/b4ce02b4666a35b8975823c5c22072ee)                                                                                                   |
| 2026-07-29 | Microsoft reported $90B quarterly revenue, Microsoft Cloud +27% year over year, and Azure +43%; the X post's $678B RPO figure needs the primary release before it is carried as Confirmed. | NVDA D1/D5 / AMD A1: already reflected in the 2026-07-29 dossier run; no duplicate ledger entry. | Reported   | No new ledger row. [AP](https://apnews.com/article/f7dff4fb9d51a2bdec56a13e5da1053d)                                                                                                                                   |
| 2026-07-31 | Moonshot reportedly accessed a 20,000-chip Nvidia cluster through Alibaba.                                                                                                                 | NVDA D4: potentially material China-compute access claim.                                        | Reported   | Parked for primary/company confirmation; do not move D4. [Bloomberg](https://www.bloomberg.com/news/articles/2026-07-31/moonshot-s-kimi-built-on-20-000-nvidia-chip-cluster-from-alibaba)                              |
| 2026-08-01 | Full-July Korea semiconductor exports were said on X to be $41B, +179% year over year.                                                                                                     | Supply/demand backdrop.                                                                          | Unverified | Not carried: the official source found supports the earlier July 1-20 print, not this full-month number. [InvestKOREA](https://www.investkorea.org/ik-en/bbs/i-5073/detail.do?ntt_sn=493391)                           |
| 2026-08-01 | OpenAI reached one billion active users and two million businesses.                                                                                                                        | NVDA D5 / AMD A1: downstream adoption.                                                           | Unverified | Not carried: the closest official source available states more than one million businesses and 800M weekly users, not the claimed figures. [OpenAI](https://openai.com/index/1-million-businesses-putting-ai-to-work/) |

## Run read

The verified portion reinforces existing hyperscaler demand and memory-tightness
evidence. Amazon's primary Q2 release confirmed AWS growth of 36.7% year over
year and more than $25B annual run rates for both AWS AI and chips. Samsung and
SK hynix confirmed continued AI-memory demand and HBM4 progress. Qualcomm's
custom-silicon claim remains Reported, and the Moonshot/Alibaba claim remains
Reported rather than policy-resolving. No NVDA or AMD driver status moved.

## Sheet export

The following row classes are now in `Dossier Feed!A351:M358`:

- Confirmed: Amazon AWS demand, Amazon Trainium commitments, Samsung server
  memory/HBM4, SK hynix HBM4/HBM4E, and Arm data-center royalties.
- Reported: Qualcomm custom-silicon engagements, Moonshot's reported Alibaba
  Nvidia cluster, and Linde's reported Arizona semiconductor-gas expansion.

Every row includes a Confidence label and `price context unavailable` rather
than an invented market-reaction field.

## Data-quality follow-up

- Re-run the two analyst accounts and continue the five active feeds after the
  X session recovers; do not infer silence from the partial scrape.
- Fetch the primary Amazon and Microsoft releases before using their detailed
  backlog/RPO figures in a panel or ledger.
- Recheck the Moonshot/Alibaba access claim for a company, government, or
  independently reported confirmation before changing the China/policy read.
