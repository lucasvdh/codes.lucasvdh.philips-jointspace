---
description: Control and automate your Philips TV with Homey.
cover: ../assets/images/xlarge.png
coverY: 0
---

# Philips TV for Homey

This app connects Philips TVs to [Homey](https://homey.app). It talks to the TV over its local API (JointSpace), so it works without a cloud account.

What you can do with it:

* **Control the TV:** power, volume, channels, inputs, apps, Ambilight, picture style, the screen, and every key on the remote.
* **React to the TV in Flows:** when an app opens, the input or Ambilight changes, or the TV starts showing an external input.
* **Check the TV's state in Flows:** whether it's on, which app is open, what it's showing.

It works with most Philips TVs from about 2014 onwards, both the older Linux (Saphi) models and the Android TVs. See [Features](overview/features.md) for the full list, and the [FAQ](overview/faq.md#will-this-app-work-with-my-tv) to check your TV.

<table data-card-size="large" data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th><th data-hidden data-card-cover data-type="files"></th></tr></thead><tbody><tr><td><strong>Homey App Store</strong></td><td>Install the app</td><td><a href="https://homey.app/a/codes.lucasvdh.philips-jointspace/">https://homey.app/a/codes.lucasvdh.philips-jointspace/</a></td><td><a href="../assets/images/large.png">large.png</a></td></tr><tr><td><strong>Source code</strong></td><td>The app on GitHub</td><td><a href="https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace">https://github.com/lucasvdh/codes.lucasvdh.philips-jointspace</a></td><td><a href=".gitbook/assets/codes.lucasvdh.philips-jointspace.png">codes.lucasvdh.philips-jointspace.png</a></td></tr></tbody></table>

## Not an official app

This app is not made, endorsed or supported by Philips or TP Vision. The JointSpace API isn't documented publicly; what the app knows about it comes from reverse engineering by the community. Some models behave differently, and a firmware update can change things.
