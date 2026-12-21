---
description: Use whenever you read a camera source's terms, choose a licence verdict, write the quote and attribution for camera_record_source, or decide whether a camera may be suggested for Derecho's monetizable YouTube stream.
---

# Camera licences and attribution

Derecho is a monetizable YouTube livestream. A camera is usable only when its source's own published terms permit reuse that includes commercial use, and you recorded that with the deciding sentence quoted word for word.

## The four verdicts

| Verdict | When | Usable |
|---|---|---|
| `allowed` | The terms put the images in the public domain, dedicate them (CC0), or license them for any use including commercial (for example CC BY, with no extra limits). | Yes |
| `allowed_with_attribution` | As above, but the terms require or ask for a credit line. | Yes, always with the credit on screen |
| `not_allowed` | Non-commercial only; personal or individual use only; a licence, agreement, registration, subscription or written permission is required; rebroadcast, redistribution or embedding prohibited; advertising next to the images prohibited (a monetized stream has ads). | Never |
| `unclear` | No terms found, terms that do not mention images or reuse, terms that conflict (for example one page says public domain and another says all rights reserved), images owned by a third party the page does not license, or anything you cannot settle from the text. | Never |

Rules of judgement:

- Read the actual terms page. A search snippet, a third-party site's summary, or a directory that says "free to use" is not the terms.
- US federal agency works (USGS, NWS, NOAA, NPS, FAA) are generally public domain, but each site also says some content belongs to others. Check that the cameras are the agency's own; if the page says third-party images need permission and you cannot tell which cameras are which, it is unclear.
- A state, city or university site is not public domain by default. It needs an explicit grant.
- A licence on a dataset (camera locations and URLs) does not by itself license the images. If the licence does not clearly cover the images, it is unclear.
- "Contact us for permission" or "media partners sign an agreement" means not_allowed under Hussain's rule, even if permission would probably be given.
- Non-commercial licences (CC BY-NC and the like) are not_allowed.
- When in doubt, unclear. Being wrong the other way costs Derecho its channel.

## The quote

- Copy the sentence or two that decide the verdict exactly as they appear in camera_check_terms (same words, same order). The code re-reads the page and refuses a quote that is not on it.
- Quote the deciding text, not the page title. For a not_allowed verdict, quote the restriction.
- Keep it under 1,500 characters.

## Attribution

- Use the credit line the terms ask for, word for word, when they give one (for example "Data courtesy of ..."). Otherwise credit the operator plainly: "Image: U.S. Geological Survey".
- Every usable source has an attribution, even when the terms do not require one. It is shown on screen with the camera and passed on by camera_recommend.
- Some terms require more than a credit (a logo kept in the corner, a notice such as "No claim to original U.S. Government works", a spoken credit). Put those in the attribution text so the operator sees them.
- Never imply the agency endorses Derecho.

## When the code downgrades you

If you record allowed but the page also contains restrictive phrases (non-commercial, personal use only, without written permission, licence required), the cache saves the source as unclear with the phrases it found. Do not try to get around it. A human (Hussain) reviews it and may mark it reviewed in the cache file.

## Expiry and re-checks

Verdicts are valid for 30 days. The code re-reads each usable source's terms page at most hourly when one of its cameras is offered or put on air: unchanged terms renew the verdict at 30 days; changed terms, or your quote gone from the page, drop the source to unclear until you read the terms again and record it again. With auto-approval on, an allowed verdict puts cameras on air with no human in the loop, so judge as if each verdict goes straight to air.
