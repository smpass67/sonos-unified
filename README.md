# Sonos Unified Controller (S1 + S2)

A self-hosted, single-container mobile web app (PWA) for controlling **both Sonos S1** (Play:5 Gen 1, Connect, etc.) **and Sonos S2** speakers together on your home Wi-Fi, with **multi-profile Spotify** browsing/search, queue management, Favorites, and Line-In/TV routing.

---

## Features

- **Unified S1 + S2 Dashboard**: Automatically discovers both S1 and S2 Sonos households on your LAN via local UPnP/SSDP and displays all rooms together with subtle `S1` / `S2` badges.
- **Native Grouping + Cross-Generation Actions**:
  - Group/ungroup S1 speakers together and S2 speakers together with native Sonos sync.
  - One-tap **Pause All** across both S1 and S2.
  - One-tap **Play Same** to launch whatever is playing on an S2 speaker onto an S1 speaker (and vice versa).
- **Multi-Profile Spotify (Family Support)**:
  - Connect multiple family members' Spotify accounts using a single free Spotify Developer App.
  - Each Android phone remembers its selected Spotify profile automatically in `localStorage`.
  - Search tracks, albums, playlists, and artists; browse Playlists, Liked Songs, Saved Albums, and Recently Played.
  - Automatically expands **Liked Songs** and **private playlists** into Spotify track URIs so they play smoothly on both S1 (Play:5 / Connect) and S2 speakers via Sonos ShareLink.
- **Sonos Favorites, Playlists & Line-In / TV Inputs**: Play saved S1/S2 Favorites, Sonos Playlists, and Line-In inputs (Play:5, Connect, Port, Amp, etc.).
- **Real-Time Live Updates**: UPnP event subscriptions + WebSockets keep volume, playback, and track art in sync across phones.

---

## 1. Deploy on Portainer (Git Repository Stack)

1. Push this repository to GitHub (or your self-hosted Git/Gitea server).
2. Open **Portainer** -> **Stacks** -> **+ Add stack**.
3. Give it a name (e.g., `sonos-unified`).
4. Choose **Repository** as the build method:
   - **Repository URL**: your Git repo URL
   - **Compose path**: `docker-compose.yml`
5. (Optional) Change `PORT` under Environment Variables if `8095` is already in use on your Linux host.
6. Click **Deploy the stack**. Portainer will build the multi-stage Docker image (React PWA + Python FastAPI/SoCo) and start it with `network_mode: host`.
7. Open `http://<your-server-lan-ip>:8095` in Chrome on your Android phone!

> **Android Home Screen Shortcut**: In Chrome on Android, open `http://<your-server-lan-ip>:8095`, tap the **⋮ menu** -> **Add to Home screen** to launch it cleanly like an app.

---

## 2. Connect Spotify (Multi-Profile Family Setup)

Because Spotify's OAuth does not allow plain `http://192.168.x.x` redirect URLs, this app includes a built-in guided loopback OAuth wizard (`http://127.0.0.1:8888/callback`) that only needs to be done **once per family member** (tokens auto-refresh forever in the `/data` Docker volume).

### Step A: Create a Spotify Developer App (once)
1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) and log in with a Spotify Premium account.
2. Click **Create app**:
   - **App name**: e.g., `Home Sonos`
   - **Redirect URI**: `http://127.0.0.1:8888/callback`
   - Check **Web API** and save.
3. Open the app's **Settings** and copy the **Client ID** and **Client Secret**.
4. Open **User Management** in the Spotify Dashboard and add the **Name + Spotify Email** of each family member who wants their own Spotify profile in the app (up to 25 users in Development Mode).

### Step B: Save Credentials & Connect Profiles in the App
1. Open the app -> **Settings** tab.
2. Paste your **Client ID** and **Client Secret**, and tap **Save Spotify App Credentials**.
3. Under **Family Spotify Profiles**:
   - Enter a nickname (e.g., `Simon`) and tap **Step 1: Open Spotify Login**.
   - Log into Spotify and approve access.
   - Your browser will redirect to `http://127.0.0.1:8888/callback?code=...` (showing a "site can't be reached" page — this is expected!).
   - Copy the full URL from your browser's address bar, paste it into **Step 2**, and tap **Complete Profile Connection**.
4. Repeat Step 3 for each family member! Each person can then pick their profile chip on the **Spotify** tab, and their phone remembers it automatically.

> **Prerequisite**: Make sure your Spotify account is already linked inside the official Sonos S1 app (for S1 speakers) and Sonos S2 app (for S2 speakers) so the speakers can stream Spotify tracks when handed a Spotify URI.

---

## 3. Troubleshooting

- **Missing S1 or S2 speakers?**
  - Verify the container is running with `network_mode: host` on a Linux host on the **same subnet/VLAN** as your speakers.
  - Go to **Settings -> Sonos Network** and add one S1 speaker IP and one S2 speaker IP under **Optional Seed Speaker IPs**, then tap **Save Seed IPs & Rescan**. One speaker IP per generation is enough to discover every speaker in that household.
- **Can't group an S1 speaker with an S2 speaker?**
  - Sonos S1 and S2 run separate hardware protocols and cannot natively sync-group. Tap the **Group** icon on any room and use **Play Same** to start the same track or station on your other generation with one tap.
