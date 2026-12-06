---
description: Adding a Philips TV to Homey, and repairing it later.
---

# Pairing

Make sure the TV is on and on the same network as Homey. Then add a device in the Homey app and choose **Philips TV**.

![](../.gitbook/assets/connect.png)

## Finding the TV

The app looks for TVs on your network: older models announce themselves over SSDP, Android TVs over mDNS. Pick yours from the list. You add one TV at a time.

![](../.gitbook/assets/select\_device.png)

If every TV it finds is already added, it says so. You can still add a TV by IP address.

![](../.gitbook/assets/all\_found\_tvs\_already\_added.png)

## Adding by IP address

If your TV isn't in the list, enter its IP address. You can find it in the TV's network settings or in your router.

<img src="../.gitbook/assets/manually_add.png" alt="" data-size="original">

If the app can't reach the TV or its API at that address, it says what it tried. Check that the TV is on and that the [API answers](../overview/faq.md#will-this-app-work-with-my-tv).

![](../.gitbook/assets/host\_unreachable.png)

## Entering the PIN

Newer TVs need a PIN. The TV shows it for 60 seconds; enter it in the Homey app.

![](../.gitbook/assets/enter\_pincode.png)

If the PIN is refused, check it and try again.

![](../.gitbook/assets/invalid\_pincode.png)

If a correct PIN keeps being refused, see [Why am I getting an incorrect pincode error?](../overview/faq.md#why-am-i-getting-an-incorrect-pincode-error)

## Done

Homey adds the TV. You can now use it in Flows.

![](../.gitbook/assets/add\_device.png)

## Repairing an existing device

Use **Repair** instead of removing and re-adding the TV, for example when its IP address changed. Open the device, tap the three dots and choose **Repair**. It goes through the same steps, but updates the existing device, so your Flows keep working.

The device is linked to the TV's hardware id, not its IP address, so Repair can tell it's the same TV.
