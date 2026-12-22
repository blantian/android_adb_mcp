# ADB MCP Server

Based on [srmorete/adb-mcp](https://github.com/srmorete/adb-mcp) under the MIT license.

<!-- mcp-name: io.github.blantian/android-adb-mcp -->

An MCP (Model Context Protocol) server for interacting with Android devices through ADB. This TypeScript-based tool provides a bridge between AI models and Android device functionality.

## Features

- 📱 Device Management - List and interact with connected Android devices
- 📦 App Installation - Deploy APK files to connected devices
- 📋 Logging - Access device logs through logcat
- 🔄 File Transfer - Push and pull files between device and host
- 📸 UI Interaction - Capture screenshots and analyze UI hierarchy
- 🔧 Shell Command Execution - Run custom commands on the device

## Prerequisites

- Node.js 22 or 24 recommended
- ADB (Android Debug Bridge) installed and in your PATH
- An Android device or emulator connected via USB or network with USB debugging enabled
- Permission to access the device (accepted debugging authorization on device)

## Installation

### npm

```bash
npx -y android-adb-mcp-server@1.0.1
```

Only connect trusted clients. This server can execute shell commands and transfer files on authorized devices.

### Manual Installation
```bash
# Clone the repository
git clone https://github.com/blantian/android_adb_mcp.git
cd android_adb_mcp

# Install dependencies
npm install

# Build the TypeScript code
npm run build

# Run the server
npm start
```

## Configuration

### ADB Path Configuration

The server uses default ADB paths. For custom ADB location:

```bash
export ADB_PATH=/path/to/adb
npx -y android-adb-mcp-server@1.0.1
```

### MCP Configuration

Add the ADB MCP server configuration:
   ```json
   {
     "mcpServers": {
       "adb": {
         "command": "npx",
         "args": [
           "-y", "android-adb-mcp-server@1.0.1"
         ]
       }
     }
   }
   ```

## Usage

### Starting the Server

**IMPORTANT: The server must be running before using any ADB tools.**

Start the server using:

```bash
npx -y android-adb-mcp-server@1.0.1
```

You should see:
```
[INFO] ADB MCP Server connected and ready
```

Keep this terminal window open while using the ADB tools.

### Batch A on dev

The development checkout has 12 tools. The published 1.0.1 package has 10.
To try this checkout, run `npm run build` and configure your client with
`command: "node"` and the absolute path to `dist/index.js` as its sole argument.
Set `ADB_PATH` in the **server process environment** if adb is outside PATH.

- `adb_devices` keeps the text table by default. Send `{"format":"json"}` to get a list with serial, state, transport ID, model, product and connection type.
- `adb_device_info` accepts `{"device":"TV-A"}`. It reads manufacturer, model, Android version, SDK, ABIs, physical and overridden screen size and density. Missing optional readings produce nulls or empty lists and field warnings.
- `adb_connection` accepts `{"action":"connect","endpoint":"tv.example:5555","timeoutMs":15000}`. Actions are `connect`, `disconnect` and `reconnect`. Supply exactly one explicit TCP endpoint, including the port. IPv6 requires brackets, e.g. `[2001:db8::1]:5555`. Use the serial shown by adb for an existing connection. This tool never pairs devices, scans networks, or requests a global disconnect. A reconnect waits for the device to disappear before connecting again.

Device commands require an exact `device` serial whenever the list has more than one entry, even if only one is online. An unavailable device is never replaced with a different target. The server pins the transport ID when available. With older ADB versions, very brief disconnects between checks may be undetectable. Operations on the same target block connection changes within this process. Other clients using the same ADB server are outside this lock.

New tools and JSON mode return JSON in the first MCP text block. Success has `ok`, `device`, `elapsedMs`, `data` and `warnings`. Tool errors use `isError` with a JSON message containing `code`, `message`, `retryable` and `details`. Check the device list after `TARGET_CHANGED` or a timeout. Never automatically replay a command with uncertain effects.

Every tool accepts `timeoutMs` between 100 and 300000. The total budget defaults to 15000 ms, or 120000 ms for install and file transfers. Text output is limited to 10 MiB. Request cancellation terminates the local ADB client, with a two-second grace period. An action already accepted by the device may still take effect.

### Local checks

`npm run test:offline` builds and runs the stdio contract tests with simulated ADB processes and an isolated release handshake. The original `npm test` requires a device and can change the foreground activity.

### Available Tools

All tools are available with the following naming convention:

#### 📱 Device Management

- `adb_devices` - List connected devices in text or JSON
- `adb_connection` - Manage one TCP connection (dev)
- `adb_device_info` - Read system and display details (dev)
- `adb_shell` - Execute shell commands on a device

#### 📦 App Management

- `adb_install` - Install an APK file using a local file path
- `adb_package_manager` - Execute Package Manager (pm) commands - list packages, grant/revoke permissions, manage apps
- `adb_activity_manager` - Execute Activity Manager (am) commands - start activities, broadcast intents, control app behavior

#### 📋 Logging

- `adb_logcat` - View device logs with optional filtering

#### 🔄 File Transfer

- `adb_pull` - Pull files from a device
- `adb_push` - Push files to a device

#### 🔍 UI Interaction

- `dump_image` - Take a screenshot of the current screen
- `inspect_ui` - Get UI hierarchy in XML format (most useful for AI interaction)

## Troubleshooting

If tools aren't working:

- **Server Issues:**
  - Ensure the server is running (`npx -y android-adb-mcp-server@1.0.1`)
  - Check server output for error messages
  - Try detailed logs: `LOG_LEVEL=3 npx -y android-adb-mcp-server@1.0.1`
  - Kill hanging processes:
    - `ps aux | grep "android-adb-mcp-server" | grep -v grep`
    - then `kill -9 [PID]`

- **Device Connection:**
  - Verify connection with `adb_devices`
  - If "unauthorized", accept debugging authorization on device
  - Check USB/network connections
  - Try restarting ADB: `adb kill-server && adb start-server`

- **ADB Issues:**
  - Verify ADB installation: `adb version`

- **Device Setup:**
  - Use an emulator (it was built using one), for real devices maybe try this:
    - Ensure USB debugging is enabled
    - For newer Android versions, enable "USB debugging (Security settings)"
    - Try different USB port or cable
    - or let me know in an issue

## Compatibility

- Android 8.0 and higher
- MCP clients including Claude in Cursor IDE
- Was built on macOS but **should** run on any POSIX compatible (Linux etc).
- Did not try on Windows but **maybe** it works.

## Contributing

- Contributions are welcome! Submit a Pull Request.
- For major changes, open an issue to discuss first.
- You can, of course, also fork it
- **Note:** this project was `vibe-coded` so if you spot some weird stuff... well now you know 🙂

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Acknowledgments

- Built with [Model Context Protocol (MCP)](https://modelcontextprotocol.io/introduction)
