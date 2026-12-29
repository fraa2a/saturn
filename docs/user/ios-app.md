# Saturn on iOS

Saturn has no App Store release. You install it from an unsigned IPA that you sign with your own Apple ID, using a sideloading tool such as [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io). The app needs iOS 18 or later.

## Get the IPA

1. In [fraa2a/saturn](https://github.com/fraa2a/saturn), open **Actions** and select **Saturn iOS**.
2. Choose **Run workflow**, or push a tag named `saturn-ios-v*`.
3. When the run finishes, download the **Saturn-iOS-unsigned** artifact and unzip it.

## Install it

Open the `.ipa` with your sideloading tool and sign it with your Apple ID. With a free Apple ID the app stops opening after 7 days, until you sign it again. AltStore can refresh it for you.

## Connect to your server

Run Saturn on your computer, then scan the pairing QR code from the app, or enter the host and pairing code. See [Remote access](./remote-access.md).

## Not included

These need a paid Apple developer account or T3's hosted services, so this build leaves them out:

- Push notifications and Live Activities
- Home Screen and Lock Screen widgets
- Sharing to Saturn from other apps
- Sign in with Apple and T3 Connect sign-in
- Over-the-air updates: to update, build a new IPA and install it over the old one
