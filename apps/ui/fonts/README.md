# Font candidates (design lab, issue #44)

`node apps/ui/fonts/fetch.mjs` downloads the candidates into `files/` (git-ignored), whole rather than Latin
subsets, from each upstream project at a pinned version, checks each file's sha256 against the one recorded in
the script, and writes `files/fonts.css`, `files/fonts.json` and each family's licence (`<Family>-OFL.txt`).
A file already present with the right hash is not fetched again. `node apps/ui/build.mjs` then puts them on the
gallery's pages; `fonts.html` compares them. None of this is in the app's bundle.

| Family | Version | Source | Licence | Files |
|---|---|---|---|---|
| Geist | 1.10.0 | [npm `geist@1.10.0`](https://github.com/vercel/geist-font) | OFL-1.1 | Geist-Variable.woff2 68 KB |
| Adwaita Sans | 51.0 | [GNOME/adwaita-fonts, tag 51.0](https://gitlab.gnome.org/GNOME/adwaita-fonts) | OFL-1.1 | AdwaitaSans-Regular.ttf (variable) 859 KB |
| Inter | 4.1 | [rsms/inter, tag v4.1](https://github.com/rsms/inter) | OFL-1.1 | InterVariable.woff2 344 KB |
| IBM Plex Sans | 1.0.0 (variable) | [npm `@ibm/plex-sans-variable@1.0.0`](https://github.com/IBM/plex) | OFL-1.1 | IBMPlexSansVar-Roman.woff2 229 KB |
| Atkinson Hyperlegible Next | commit 7925f50 | [googlefonts/atkinson-hyperlegible-next](https://github.com/googlefonts/atkinson-hyperlegible-next) | OFL-1.1 | AtkinsonHyperlegibleNext-wght.woff2 47 KB |
| Geist Mono | 1.10.0 | [npm `geist@1.10.0`](https://github.com/vercel/geist-font) | OFL-1.1 | GeistMono-Variable.woff2 70 KB |
| JetBrains Mono | 2.304 | [JetBrains/JetBrainsMono, tag v2.304](https://github.com/JetBrains/JetBrainsMono) | OFL-1.1 | JetBrainsMono-wght.ttf 296 KB |
| Adwaita Mono | 51.0 | [GNOME/adwaita-fonts, tag 51.0](https://gitlab.gnome.org/GNOME/adwaita-fonts) | OFL-1.1 | Regular, Bold (ttf) 2,769 KB |
| IBM Plex Mono | 2.5.0 | [npm `@ibm/plex-mono@2.5.0`](https://github.com/IBM/plex) | OFL-1.1 | Regular, Medium, SemiBold, Bold (woff2) 196 KB |
| Atkinson Hyperlegible Mono | commit 154d503 | [googlefonts/atkinson-hyperlegible-next-mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono) | OFL-1.1 | AtkinsonHyperlegibleMono-wght.woff2 25 KB |
| Iosevka | 34.9.2 | [be5invis/Iosevka, release v34.9.2](https://github.com/be5invis/Iosevka), three entries of `PkgWebFont-Unhinted-Iosevka` read by range | OFL-1.1 | Regular, Medium, Bold (woff2) 3,370 KB |
| Commit Mono | 1.143 | [eigilnikolajsen/commit-mono, release v1.143](https://github.com/eigilnikolajsen/commit-mono) | OFL-1.1 | 400, 700 (otf) 538 KB |
| Adobe Blank (helper, not a candidate) | 1.045 | [adobe-fonts/adobe-blank, tag 1.045](https://github.com/adobe-fonts/adobe-blank) | OFL-1.1 | AdobeBlank.otf.woff 7 KB |

Adobe Blank draws every code point as nothing with no width; the fonts page measures a character in
"candidate, Adobe Blank" to tell whether the candidate has it.
