# ASODock Fastlane Rank Check

Will changing an iOS subtitle from **Daily Planner** to **Daily Organizer** remove the last mention of “planner”? This GitHub Action checks the Fastlane name, subtitle and keyword field together on each metadata pull request.

[Compare your own CSV and Fastlane files locally in a browser](https://asodock.com/tools/app-store-metadata-diff?via=repo_action#applyra) · [See the PR comment](https://github.com/ichbinhyeok/asodock-fastlane-rank-check/pull/1#issuecomment-8172934889)

[Install the workflow](#install) and run the manual setup check. It shows which files cover your phrases without sending a rank request. No Apple credentials, Fastlane installation or ASODock account required. Public checks and PR comments each require an explicit opt-in.

After the update appears in the store, [recheck your app and select phrases](https://asodock.com/tools/keyword-recheck?via=repo_action#check). Confirm daily tracking in your account. Free covers five keywords for one app in one market. [Review Starter](https://asodock.com/pricing?via=repo_action) for a second market or more keywords.

## Decide which phrase to protect

Before changing a production workflow, ask your [connected agent](https://asodock.com/integrations/codex?via=repo_action) to run `compare_public_keyword_ranks` with the public app link and market. Inspect the suggested phrase, source, date and search depth. Only add an explicitly chosen phrase to the protected terms in the base branch. A deferred lookup leaves the rank unknown. Save the retry time and [resume from a local file](https://github.com/ichbinhyeok/asodock-cli#start-from-an-app-link-in-this-checkout). Never send unpublished Fastlane or Expo copy to a public lookup.

## Install

Save this as `.github/workflows/app-store-rank.yml`. Replace the public **app ID**, **country** and **phrase** with yours. This example reads `fastlane/metadata/en-US` with per-file fallback to `default`.

```yaml
name: App Store keyword review
on:
  workflow_dispatch:
  pull_request:
    paths: ['fastlane/metadata/**']
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    timeout-minutes: 3
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 2
          persist-credentials: false
      - uses: ichbinhyeok/asodock-fastlane-rank-check@v1.5.0
        with:
          app_id: '1499198946'
          country: US
          keywords: |
            daily planner
```

1. Commit to your default branch. Go to **Actions → App Store keyword review → Run workflow**. The summary lists the three files it actually read, including any fallback to `default/`. Check the paths first, then look for **Covered** or the missing words for each phrase. This setup check makes no rank request and posts no comment. It checks local coverage only. Verify the app ID and storefront yourself.
2. Edit `name.txt`, `subtitle.txt` or `keywords.txt` on a branch and open a pull request. Read the job summary under **Actions → App Store keyword review**. The summary numbers affected phrases and counts missing words by default. Anyone with access to your repository can read the scope file. Set `show_public_phrases` to true only to show approved public phrases and missing words. Inline inputs may also appear in GitHub workflow logs. Keep any sensitive inputs out of Git and Actions. To send only newly affected public phrases with the listing ID and country to ASODock, add `allow_public: 'true'` to the action inputs. Keep private phrases out of the workflow. Existing v1.2.1 users must opt in when upgrading.
3. Want the result on the PR itself? Add `pull-requests: write` alongside `contents: read`, then add `token: ${{ github.token }}` alongside `app_id`. Fork PRs still use the summary.

## Reuse selected results on the next release

Give the Action step an `id: rank`. Under its existing `with` block add `allow_public: 'true'` and `next_release_phrases: 'daily planner'`. For multiple public phrases use one per line. This selection controls only the checklist. Public lookup still covers **all** protected phrases that lost a word. The default checklist is empty.

Add the following step to the same job if readers may see the selected public phrases. Copy the resulting checklist into the next PR. It contains only dated observations for matching affected phrases. A missing rank, an offline review or a setup run yields no checklist. No drafts, tokens or Git identifiers are included. Recheck links require the separate link option below.

```yaml
      - name: Prepare the next release checklist
        env:
          REVIEW: ${{ steps.rank.outputs.next_release_markdown }}
        run: |
          if [ -n "$REVIEW" ]; then
            printf '\n%s\n' "$REVIEW" >> "$GITHUB_STEP_SUMMARY"
          fi
```

## Before applying an ASC keyword diff

Keep your export on your own machine. After `asc metadata keywords diff` and before any write, run [the local read-only review](https://github.com/ichbinhyeok/asodock-cli/blob/v1.5.0/README.md#check-a-report-before-you-ship). Try `npx --yes github:ichbinhyeok/asodock-cli#v1.5.0 release sample applyra` to replay a synthetic #1 removal offline after download. The Action itself reads committed Fastlane files, without credentials for Apple. Never use a privileged checkout of submitted pull request code.

## What changes trigger a lookup?

| Edit | Result |
| --- | --- |
| Only release_notes.txt or whats_new.txt changed | Skip coverage checks. No lookup. |
| Remove “planner” from the subtitle and keep it in the keyword field | Still covered. No lookup. |
| Remove its last occurrence across all three fields | Flag “daily planner” for recheck. If approved, look it up and show the missing word, position, source, depth and time. |
| The base listing already lacked “planner” | No new loss. The manual setup check flags the gap. |

In the [example review](https://github.com/ichbinhyeok/asodock-fastlane-rank-check/pull/1#issuecomment-8172934889), Structured ranked **#1 of 10** for “daily planner” in a cached US App Store web observation on December 29, 2026 at 03:25 UTC. The proposed edit was illustrative. There is no measured rank for that draft. [Recheck that public example](https://asodock.com/tools/app-store-keyword-rank-checker?app=https%3A%2F%2Fapps.apple.com%2Fus%2Fapp%2Fid1499198946&country=US&keyword=daily+planner&sample=1&via=repo_action).

## Adapt the workflow

- Enter one to five phrases, one per line, up to 80 characters each. Words can appear across different fields. The check ignores case, punctuation and word order. It does not infer synonyms or stemming.
- For another locale, set `locale: fr-FR` and choose the corresponding storefront, for example `country: FR`. For a nested app, set `metadata_path: ios/fastlane/metadata` and update the paths filter to `ios/fastlane/metadata/**`.
- Commit all three files in the chosen locale or `default/`. An empty field can be an empty text file. Keep the default PR merge checkout with at least two commits. Use trusted constants for the inputs and review workflow edits separately.
- The manual run returns `setup-ready` or fails with `setup-incomplete`. A PR returns `coverage-review` for an offline finding, `no-covered-term-lost`, `ranked-term-needs-review` or `ranking-evidence-needs-review` in the `result` output. PR findings are advisory by default. Set `fail_on_ranked_removal: 'true'` with `allow_public: 'true'` to block on an observed position.
- Missing or limited results are labeled. Compare readings from the same source and depth. The action can show a separate iTunes Search reading if App Store web evidence is unavailable. It never treats an unavailable position as zero.

## Already using a scope file?

Keep your [two-file workflow](https://github.com/ichbinhyeok/asodock-fastlane-rank-check/blob/v1.5.0/.github/workflows/fastlane-rank-review.yml). Leave the inline fields above out. The default [aso/rank-scope.json](https://github.com/ichbinhyeok/asodock-fastlane-rank-check/blob/v1.5.0/aso/rank-scope.json) is read from the PR base commit or the selected commit for a manual run. Add `workflow_dispatch:` under `on:` for setup checks. You can also [download a scope file from the metadata comparison tool](https://asodock.com/tools/app-store-metadata-diff?via=repo_action).

```json
{
  "appUrl": "https://apps.apple.com/us/app/id1499198946",
  "country": "US",
  "protectedKeywords": ["daily planner"],
  "fastlane": { "locale": "en-US", "metadataPath": "fastlane/metadata" }
}
```

Change `scope_path` and the workflow path filters if you move the file. A complete inline configuration replaces the default file. A custom path cannot be combined with inline inputs. To allow direct [Apple iTunes Search](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html) only when ASODock reaches its service limit, add `"appleCatalogOnServiceLimit": true` in the file. This also requires the public lookup opt-in. It sends affected phrases and country to Apple.

## Recheck after release

Set `include_recheck_links: 'true'` on the action step to add a separate link per affected phrase. The default is **off**. Enabling links also reveals the corresponding search phrases. Opening the checker fills in a public listing, country and one phrase. You decide when to run the check. The bundled Structured example is marked as a sample.

The action reads committed files through Git without running your app or Fastlane. It sends no draft text or repository identifiers to ASODock. After a deferred lookup wait for the reported retry interval, then rerun only with permission. Keep search language separate from metadata locale. Anyone who can read a summary or comment can see its findings. A same-repository comment updates in place when coverage returns. Optional links can also put phrases in URLs, browser history and server logs.

## Reproduce the wording checks locally

Run `node --test phrases.test.mjs` with Node 24. The six synthetic iOS edits below protect **daily planner**. The starting title is Example, the subtitle is Daily Planner and the keyword field contains notes. In the last case the starting subtitle is Organizer. The test blocks network access through fetch and checks the JSON output and summary.

| New title | New subtitle | New keywords | Local finding | Eligible for a lookup if enabled |
| --- | --- | --- | --- | --- |
| Example | Daily Organizer | notes | lost | Yes |
| Daily Notes | Organizer | planner | words | No |
| Example | Planner Daily | notes | words | No |
| Daily Planner | Organizer | notes | moved | No |
| Example | DAILY — PLANNER | notes | exact | No |
| Example | Daily Organizer | notes | no-exact-baseline | No |

The summary uses the phrase number from your configuration. An exact phrase can disappear while every word remains. In that case the Action shows a wording advisory and still returns `no-covered-term-lost`. A phrase that moves intact also gets a local notice. Commas separate keyword entries. Matching normalizes case and punctuation. Review ambiguous word boundaries by hand. These checks cannot tell you how Apple indexes a phrase.

For CSV and read-only metadata plan checks, try the [CLI examples](https://github.com/ichbinhyeok/asodock-cli/tree/v1.5.0) or [release skill](https://github.com/ichbinhyeok/asodock-skills/tree/v1.5.0/skills/asodock-release-check). Their coverage field also tracks whether all component words were present before an edit. They report `absent` in the final example.

## Compare storefronts after a release

Try the companion CLI with Node.js 22.12+ to compare saved results from Japan.

```sh
npx --yes github:ichbinhyeok/asodock-cli#v1.5.0 localize sample JP 1499198946
```

> Which competing apps appear for both “daily planner” and “一日の予定” in Japan? Check my app by ID. Use the saved results only.

On December 29, 2026, the two Japanese App Store web top tens shared **one ID**, 1528015231. Structured (1499198946) was #1 of 11 for the English phrase and absent from 12 local results. Substitute your iOS ID. A missing row says nothing about demand. Recheck the same phrases after release before deciding what to track.

Install the optional agent skills with `npx skills add ichbinhyeok/asodock-skills`. [Copy a project example](https://github.com/ichbinhyeok/asodock-skills/blob/main/docs/project-recipes.md) · [Install an individual skill](https://github.com/ichbinhyeok/asodock-skills#individual-skills)

[Compare listing drafts](https://asodock.com/tools/app-store-metadata-diff?via=repo_action) · [Check an ASC diff or Fastlane change offline](https://github.com/ichbinhyeok/asodock-cli/blob/v1.5.0/README.md#check-a-report-before-you-ship)
