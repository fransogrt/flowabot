# flowabot

Discord bot focused on osu! features. Shows scorecards, stat lookups, beatmap renders, pp calculations, and more. Also supports League of Legends and Valorant profile commands.

Full command list: [COMMANDS](COMMANDS.md)

---

## Installation

### Prerequisites

- **Using Linux or macOS is recommended** (No support for Windows, here's two unofficial guides to run it on Windows if you wanna try anyway: https://github.com/LeaPhant/flowabot/issues/9, https://pastebin.com/g6yuxCCf)
- Git (https://git-scm.com/book/en/v2/Getting-Started-Installing-Git)
- Node.js 22 or higher (https://nodejs.org/)
- Discord bot token and client ID (https://discord.com/developers/applications/)
- osu! OAuth credentials (client ID + secret) — [osu! account settings](https://osu.ppy.sh/home/account/edit#oauth)

### Setup

```bash
git clone https://github.com/fransogrt/flowabot.git
cd flowabot
npm install
```

Run the configuration wizard:

```bash
npm run config
```

Follow the prompts. Press Enter to skip optional features.

Start the bot:

```bash
npm start
```

If you provided a Discord client ID during config, you'll get an invite link to add the bot to your server.

### Optional credentials

Some commands require additional API keys set in `config.json`:

| Key | Command | Where to get |
|-----|---------|--------------|
| `credentials.riot_api_key` | `;lol` | [Riot Developer Portal](https://developer.riotgames.com/) |
| `credentials.henrikdev_key` | `;val` | [Henrik Dev API](https://docs.henrikdev.xyz/) |

---

##### Credits to original creator of the bot: [COMMANDS](https://github.com/LeaPhant/flowabot)