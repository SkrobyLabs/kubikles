# Companion phone trust onboarding

Kubikles can create a private, per-desktop HTTPS root for **Link phone**. The
root can authenticate any server certificate signed with it, so install it only
on phones you control and remove it when the desktop or root is no longer
trusted. The displayed SHA-256 fingerprint, label, and expiry help identify the
root; they do not authenticate an untrusted transfer channel.

1. At the bottom of the desktop sidebar, choose **Link phone → Pair phone**. Choose the Wi-Fi or Ethernet address
   that your phone can reach. Use a VPN address only if the phone uses that
   VPN. A DNS name listens on all interfaces. **Generate certificate** saves
   the certificate without opening a port. Choose **Start companion** when
   you are ready to accept connections on the trusted network.
2. For an iPhone, save the `.mobileconfig`. On Windows, use a trusted private
   account that is already signed in to Mail on your phone. On a Mac, you can
   also use AirDrop. Open the profile on the phone, then **Settings > General > VPN & Device
   Management > Kubikles Companion Trust > Install**. **Profile Downloaded >
   Install** is an optional shortcut while it is available. Then open **Settings
   > General > About > Certificate Trust Settings** and enable full trust for
   that specific Kubikles root. Developer Mode is not required. If the profile
   is installed but no Kubikles root switch appears, keep the exported profile
   and certificate for support inspection. Wait until you can verify the
   installation before pairing.
3. For Android, save the `.cer`. On the controlled desktop upload it to a
   private Google Drive folder using the same account signed into the phone. On
   the phone verify the account avatar/email, use **More > Download**, then use
   **Settings > Security & privacy > More security settings > Encryption &
   credentials > Install a certificate > CA certificate**. Do not select Wi-Fi
   or user/client certificate. A direct USB file transfer is also possible
   where supported; macOS MTP support varies.
4. Choose **Check HTTPS**. Scan the first code or type the token-free
   `https://host:8443/companion/` address in the phone browser. Stop at
   any security warning. If you reached Kubikles without a warning, select
   **It opened without a warning** on the desktop.
5. Choose **Create invitation** and scan the new code on your phone. This code
   grants access to your clusters. Keep it private. The invitation is single-use
   and expires after five minutes. **Back to HTTPS check** and Cancel invalidate
   a displayed, unused invitation. **New invitation** replaces it.

Closing the dialog leaves a running companion available. The **On** badge
beside **Link phone** means the HTTPS listener is running. It lights up and
pulses while a paired Companion browser is connected. With reduced motion,
the highlight stays steady. Choose **Link phone → Stop companion → Stop and sign out**
to turn it off.

Stop Companion before changing its address or root. Revoking access or logging
out removes the pairing. The phone keeps the installed root. Resetting a root
requires Link phone to be disabled,
changes its identity, and requires removing the old phone root before installing
the new one. On Windows, the managed store lives in
`%LOCALAPPDATA%\kubikles\companion-trust`. Kubikles checks the owner and
[protected access list](https://learn.microsoft.com/en-us/windows/win32/secauthz/security-descriptor-string-format)
of the directory and each file. Both private keys use
[Windows Data Protection](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)
in current-user scope. If the account cannot unlock them or the filesystem
cannot enforce the permissions, use the original account or choose **Set
existing certificate**. Kubikles never falls back to an unprotected key.

Windows may ask whether Kubikles can accept incoming connections. Only allow
access on a trusted private network where you intend to pair. Kubikles does
not change firewall rules. If the phone cannot reach the page, check that
the phone and PC can communicate on that network and the selected adapter
is still connected. A WSL or Hyper-V address is usually for a virtual network.

Apple documents [email-delivered profile installation](https://support.apple.com/en-ie/102400)
and the separate [manual TLS root trust step](https://support.apple.com/en-gb/102390).
The profile and its root certificate have distinct
[Apple payload identifiers](https://developer.apple.com/documentation/devicemanagement/commonpayloadkeys)
and UUIDs that stay the same when you change the network address.
Android menu names vary by device and policy; use the device administrator or
vendor documentation when the CA option is unavailable.

One user has reported successfully installing the generated profile through
**VPN & Device Management** and enabling its full-trust switch. That report
does not replace the physical browser and pairing verification matrix.

### Using an existing certificate

In **Manage certificate**, choose **Set existing certificate**. Use **Browse**
to select the PEM certificate chain and its matching private key, or paste
their paths. The bind address and the advertised HTTPS address must use the
same port. For example, bind to `192.168.1.20:8443` and advertise
`https://phone.example:8443` if that name points to this computer and the
certificate covers it. Use an address your phone can reach on a trusted network.

**Set certificate** keeps the paths in memory until the desktop app closes.
**Start companion** verifies the pair before opening the listener. If you
use a managed certificate, **Manage certificate** also lets you save the
public certificate or iPhone profile while phones are connected.

### Returning to companion

You can add the Companion page to the phone's home screen. The Kubikles icon
opens the clean Companion address. After you quit and reopen Kubikles, choose
**Link phone → Resume companion** on the same trusted network. Reopen Companion
on your phone. If you supplied your own TLS files, select them again and use
the same HTTPS address and certificate key.

Kubikles remembers a paired phone until you choose **Revoke**, **Stop and
sign out**, or **Log out** on the phone. To revoke a lost phone, open **Link
phone** and choose **Revoke** beside it. This works even while Companion is off.

Browser sign-in renews automatically when you use Companion. If **Link phone**
shows a renewal warning, open Companion in that browser. Choose **Renew now**
if the phone still shows a warning. A browser can clear its data, and an
installed app can have separate storage. If you see **Session ended** or
**Pair this phone**, create a new invitation in **Link phone → Pair phone**.
In the app, choose **Scan invitation QR code** or **Paste an invitation link**.
Use the private invitation that Kubikles creates after the HTTPS check.

To change networks, stop companion and choose **Manage certificate**. Select
the new address and choose **Update address**. This preserves the root. To
discard it deliberately, choose **Remove saved certificate** and confirm.
Generate and install a new certificate before pairing again.
