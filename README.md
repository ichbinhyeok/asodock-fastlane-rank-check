# ASODock Fastlane Rank Check

Catch App Store metadata edits that remove words from a search phrase you protect. When a pull request drops one of those words from the title, subtitle and keyword field combined, the action looks up the app's public storefront position and shows the evidence in the PR.

## See a real review

[Open the example pull request](https://github.com/ichbinhyeok/asodock-fastlane-rank-check/pull/1#issuecomment-8172934889). In this demo, replacing “Daily Planner” with “Daily Organizer” drops the word “planner”. The cached US App Store web observation placed Structured at #1 of 10 on December 29, 2026 at 03:25 UTC. The edit was illustrative. We have no post-release result for it.

[Run the same query in the public checker](https://asodock.com/tools/app-store-keyword-rank-checker?app=https%3A%2F%2Fapps.apple.com%2Fus%2Fapp%2Fid1499198946&country=US&keyword=daily+planner&sample=1&utm_source=github&utm_medium=readme&utm_campaign=rank_review). No Apple credentials are required. Check the source, time and result depth before comparing readings.

[Compare my current and proposed listing](https://asodock.com/tools/app-store-metadata-diff?utm_source=github&utm_medium=readme&utm_campaign=rank_review). Check the words locally in your browser, then download `rank-scope.json` for the next step.

## Install

1. Copy [the workflow](.github/workflows/fastlane-rank-review.yml) into the same path in your repository.
2. Create [aso/rank-scope.json](aso/rank-scope.json) with your public iOS App Store URL, a two-letter uppercase storefront code and one to five exact phrases under `protectedKeywords`. Commit the workflow and scope to your base branch before opening a metadata PR.
3. Open a pull request after editing `fastlane/metadata`. Keep the default PR merge checkout and fetch depth of at least two.

The workflow calls `ichbinhyeok/asodock-fastlane-rank-check@v1` and uses your repository's built-in GitHub token for comments. There are no Apple or ASODock credentials to configure.

The default locale is `en-US`. The action reads `name.txt`, `subtitle.txt` and `keywords.txt`, falling back to `default/` per file. Set `fastlane` in the scope if your Fastlane layout differs.

```json
{
  "appUrl": "https://apps.apple.com/us/app/structured-daily-planner/id1499198946",
  "country": "US",
  "protectedKeywords": ["daily planner"],
  "fastlane": { "locale": "en-US", "metadataPath": "fastlane/metadata" }
}
```

Update the workflow's path filters if your metadata or scope files live elsewhere. Set the action input `scope_path` if you move the scope file.

Set `"appleCatalogOnServiceLimit": true` in the scope to allow a direct [Apple iTunes Search](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/Searching.html) reading if ASODock exhausts its own lookup allowance. This opt-in sends the affected phrases and storefront code to Apple, and the review identifies this separate source. The action honors storefront rate limits.

## What reviewers see

- The exact search term, missing words, storefront, observed position and result depth, source, and UTC observation time. The report labels cached or retained readings. When the App Store web check cannot observe the app, it can show a separately sourced iTunes Search position if available.
- One bot comment, updated as the PR changes. If a later edit restores coverage, an existing comment records that. For fork PRs the report is in the workflow run summary, where it works without a write token.
- Advisory by default. Set `fail_on_ranked_removal: 'true'` on the action step to make an observed ranked removal fail the check.

The workflow reads Fastlane metadata and the list of approved phrases from Git, without running Fastlane or your app code. It sends the public app URL, storefront code and affected phrases to [ASODock](https://asodock.com). Choose phrases you are comfortable sharing with that service. The comment is visible to anyone who can read the pull request.

## Recheck a term after release

Starting with v1.1.0, you can link each finding to its own search. The default is off. Set `include_recheck_links` on the workflow step, outside the scope file.

```yaml
- uses: ichbinhyeok/asodock-fastlane-rank-check@v1
  with:
    token: ${{ github.token }}
    include_recheck_links: 'true'
```

Each link puts **one** affected phrase, the public app URL and country in a browser URL with static campaign tags. These may appear in browser history and server logs. Anyone who can read the summary or comment can see the link. Leave this off if the phrases should stay out of URLs. The bundled US “daily planner” example for Structured is marked as a sample.

Open the link when the change is live, review the inputs, then run the check. Tracking is optional. A change from App Store web to iTunes Search is a change of source. Keep those readings separate.

The included Fastlane metadata is a demo fixture. Its observed rank belongs to the real public app and storefront. A rank is evidence to consider when reviewing an edit. The effect of the proposed metadata on App Store rankings is unmeasured.
