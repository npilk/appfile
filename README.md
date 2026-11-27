<!-- Generated from index.html by `npm run site`. Edit that file, not this one. -->

# Appfiles

Live site: https://npilk.github.io/appfile/

An **appfile** is my name for a **saveable, shareable, interactive HTML file**, meant to be opened from your computer instead of hosted online.

- AI is making it easy for anyone to create beautiful, interactive HTML pages.
- In theory, these could replace and improve on spreadsheets, presentations, and other documents.
- But without web hosting and a database, there’s no simple way to make them editable, save your changes, and share with others.
- [`appfile.js`](appfile.js) is a simple script that makes HTML files saveable. Ask an AI agent to add it to your file, or just point them to this website. There’s also a [guide for AI agents](LLM-GUIDE.md).

## Example appfiles

- [Espresso Log](https://npilk.github.io/appfile/examples/Espresso%20Log.html): track your coffee experiments over time
- [Invoice](https://npilk.github.io/appfile/examples/Invoice.html): a base template to edit, print, or export
- [Project Questionnaire](https://npilk.github.io/appfile/examples/Project%20Questionnaire.html): a form for clients to complete and return
- [Apartment Hunt](https://npilk.github.io/appfile/examples/Apartment%20Hunt.html): a scoring system to balance two people's preferences

## Features

- Edit and save your changes locally
- Easily send to others, like you would with any other file
- Files open in any browser - no app needed
- Allows much richer and more intuitive design than a spreadsheet or document
- No lock-in to a single AI system

## Downsides

- No ‘multi-player’ / live collaboration on a single shared file (like Google Docs)
- No built-in AI capabilities (like you’d get with Claude Artifacts) or anything else that needs a server
- The first time you save an appfile after opening it, you have to pick where to save it
- Works best in Chrome; functionality is limited in Firefox, Safari, and other browsers

Anthropic recently added a feature where you can [save Claude Artifacts as apps](https://claude.com/resources/articles/install-as-app). This is handy for an individual, but doesn’t really help you share your work with others.

Ultimately, I think they should instead define and start using the `.claude` file format. This would be similar to HTML but open in the Claude app. Users could edit these files, ask AI to edit them, and perhaps get access to AI capabilities within the file, then save and share with others, or turn them into an Artifact to host, etc. OpenAI could do the same thing with `.chat` or `.codex`.

In the meantime, you can use [`appfile.js`](appfile.js)! Or just ask your AI to implement something similar in your artifacts.

## Related reading and similar thinking

- [File over app](https://stephango.com/file-over-app)
- [The Web Is More Than Enough](https://ftrain.com/aboard-the-web-is-more-than-enough)
- [mmm.page](https://mmm.page)
- [Simon Willison’s tools](https://tools.simonwillison.net)
- [bento.page](https://bento.page)
