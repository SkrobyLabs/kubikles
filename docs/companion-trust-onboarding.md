# Companion phone trust onboarding

Kubikles can create a private, per-desktop HTTPS root for **Link phone**. The
root can authenticate any server certificate signed with it, so install it only
on phones you control and remove it when the desktop or root is no longer
trusted. The displayed SHA-256 fingerprint, label, and expiry help identify the
root; they do not authenticate an untrusted transfer channel.

1. In **Link phone**, choose a LAN address or enter an IP address/DNS name. Do
   not choose a VPN address unless the phone is on that VPN. Prepare the trust
   root while Link phone is disabled.
2. For an iPhone, save the `.mobileconfig`, then AirDrop it from the controlled
   desktop and accept it on the phone. Open **Settings > General > VPN & Device
   Management > Kubikles Companion Trust > Install**. **Profile Downloaded >
   Install** is an optional shortcut while it is available. Then open **Settings
   > General > About > Certificate Trust Settings** and enable full trust for
   that specific Kubikles root. Developer Mode is not required. If the profile
   is installed but no Kubikles root switch appears, keep the exported profile
   and certificate for support inspection; do not assume the installation is
   complete. Private email to an account already signed into iPhone Mail is a
   concise alternative transfer route.
3. For Android, save the `.cer`. On the controlled desktop upload it to a
   private Google Drive folder using the same account signed into the phone. On
   the phone verify the account avatar/email, use **More > Download**, then use
   **Settings > Security & privacy > More security settings > Encryption &
   credentials > Install a certificate > CA certificate**. Do not select Wi-Fi
   or user/client certificate. A direct USB file transfer is also possible
   where supported; macOS MTP support varies.
4. Open the token-free `https://host:8443/companion/` URL. Do not continue past
   a certificate warning. Once it opens without a warning, return to Kubikles
   and explicitly create a fresh five-minute pairing invitation.

Disable Link phone before changing its address or root. Disabling, restarting,
revoking, or logging out invalidates application pairing but does not remove the
root from the phone OS. Resetting a root requires Link phone to be disabled,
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
Android menu names vary by device and policy; use the device administrator or
vendor documentation when the CA option is unavailable.

One user has reported successfully installing the generated profile through
**VPN & Device Management** and enabling its full-trust switch. That report
does not replace the physical browser and pairing verification matrix.

### Returning to companion

Kubikles keeps the managed trust root, server certificate and selected hostname in its private configuration directory. Reopening **Link phone** restores that hostname and shows the saved certificate fingerprint. Choose **Start companion** to reuse this setup; exporting or reinstalling trust is unnecessary on a phone that already trusts that root.

**Pair a phone** is a separate expandable section. It offers certificate exports for another phone and creates an invitation only on request. Sessions currently end when companion stops or Kubikles exits, so reconnecting after restart needs a new invitation, but not a new trusted certificate.

To deliberately replace the root, stop companion and choose **Create new certificate**, then confirm. Phones must install and trust the replacement. Changing the hostname or renewing an expiring server certificate keeps the same root, so it does not require reinstalling phone trust.
