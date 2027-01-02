# Brand guidelines

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/kloud-stacked-on-dark.svg">
  <img src="brand/kloud-stacked-on-light.svg" alt="Axilune Kloud" height="96">
</picture>

## Name

- **Axilune Kloud** is the full name. Use it on the website, in docs and wherever someone
  meets the product for the first time: the browser tab, sign in, invitations, emails and
  the names that other services show, such as an authenticator app.
- **Kloud** is enough inside the product and after the first mention on a page.
- In text, write both words with a capital. Only the logo is in lowercase.

Technical names stay `kloud`: packages, images, containers, volumes, paths, database names
and `KLOUD_` variables. Installed servers depend on them.

## Logo

A cloud, cut along the same axis as the Axilune moon, with blue poles.

| Logo    | File              | Use                                                         |
| ------- | ----------------- | ----------------------------------------------------------- |
| Full    | `kloud-full-*`    | First introductions with enough width, such as sign in      |
| Stacked | `kloud-stacked-*` | First introductions in a narrow or square place             |
| Compact | `kloud-compact-*` | Inside the product, such as the sidebar                     |
| Mark    | `kloud-mark-*`    | Without the name, from 32 px                                |
| Small   | `kloud-small-*`   | Without the name, under 32 px. It has no poles              |
| Icon    | `kloud-app-icon`  | App icon with rounded corners                               |
| Avatar  | `kloud-avatar`    | Profile pictures and icons that get their corners elsewhere |
| Favicon | `kloud-favicon`   | Browser tab                                                 |

Each logo with a `*` has four versions:

- `on-dark` and `on-light` for a dark or light background.
- `black` and `white` for one color, such as print or a colored background.

Under 32 px, drop the poles. Use the files as they are: do not redraw, recolor or stretch them.

## Colors

| Color     | Value     | Use                                                 |
| --------- | --------- | --------------------------------------------------- |
| Blue      | `#7BC4FD` | Poles on dark, icon background, favicon             |
| Deep blue | `#1C78C8` | Poles on light                                      |
| Ink       | `#0F1112` | Dark background, and the cloud and "kloud" on light |
| Mist      | `#F1EFF5` | Light background, and the cloud and "kloud" on dark |
| Gray      | `#A3A9B2` | "axilune" on dark                                   |
| Dark gray | `#5C6470` | "axilune" on light                                  |

Coral is not a brand color here. In Kloud it means that something needs attention.

## Files

All logos are in [docs/brand](brand). The website has its own copies, because its image is
built without the docs. Change both when a logo changes:

- `apps/website/src/brand`: the logos of the `Logo` component. Use that component for every
  logo in the interface.
- `apps/website/public`: `favicon.svg`, `favicon-32.png` (made from `kloud-favicon.svg`) and
  `apple-touch-icon.png` (180 px, made from `kloud-avatar.svg`).
