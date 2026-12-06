---
description: Adding a Philips TV to Homey, and repairing it later.
---

# Pairing

Make sure the TV is on and on the same network as Homey. Then add a device in the Homey app and choose **Philips TV**.

<figure><img src="../.gitbook/assets/connect.png" alt="Adding a Philips TV in the Homey app" width="300"><figcaption></figcaption></figure>

## Finding the TV

The app looks for TVs on your network: older models announce themselves over SSDP, Android TVs over mDNS. Pick yours from the list. You add one TV at a time.

<figure><img src="../.gitbook/assets/select_device.png" alt="The list of TVs found on the network" width="300"><figcaption></figcaption></figure>

If every TV it finds is already added, it says so. You can still add a TV by IP address.

<figure><img src="../.gitbook/assets/all_found_tvs_already_added.png" alt="Every TV found is already added" width="300"><figcaption></figcaption></figure>

## Adding by IP address

If your TV isn't in the list, enter its IP address. You can find it in the TV's network settings or in your router.

<figure><img src="../.gitbook/assets/manually_add.png" alt="Adding a TV by IP address" width="300"><figcaption></figcaption></figure>

If the app can't reach the TV or its API at that address, it says what it tried. Check that the TV is on and that the [API answers](../overview/faq.md#will-this-app-work-with-my-tv).

<figure><img src="../.gitbook/assets/host_unreachable.png" alt="The TV could not be reached" width="300"><figcaption></figcaption></figure>

## Entering the PIN

Newer TVs need a PIN. The TV shows it for 60 seconds; enter it in the Homey app.

<figure><img src="../.gitbook/assets/enter_pincode.png" alt="Entering the PIN shown on the TV" width="300"><figcaption></figcaption></figure>

If the PIN is refused, check it and try again.

<figure><img src="../.gitbook/assets/invalid_pincode.png" alt="The PIN was refused" width="300"><figcaption></figcaption></figure>

If a correct PIN keeps being refused, see [Why am I getting an incorrect pincode error?](../overview/faq.md#why-am-i-getting-an-incorrect-pincode-error)

## Done

Homey adds the TV. You can now use it in Flows.

<figure><img src="../.gitbook/assets/add_device.png" alt="The TV is being added" width="300"><figcaption></figcaption></figure>

## Repairing an existing device

Use **Repair** instead of removing and re-adding the TV, for example when its IP address changed. Open the device, tap the three dots and choose **Repair**. It goes through the same steps, but updates the existing device, so your Flows keep working.

The device is linked to the TV's hardware id, not its IP address, so Repair can tell it's the same TV.
