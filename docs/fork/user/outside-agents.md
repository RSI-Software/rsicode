# Outside agents in RSI Code

RSI Code ships **without T3 Connect**, so outside agents reach an environment at **its own address**.
[Outside agents](../../user/outside-agents.md) covers the rest; this page covers **what differs**.

## Add RSI Code to an app

Run **Use T3 Code in another app (MCP)** from `Ctrl+K` or **Settings → Sharing & access**:

1. Pick the **app** and what it **may do**
2. Copy the **URL** and get a **code**
3. Paste the code on the app's **sign-in page**

A code works **once**, for **5 minutes**, at **that level only**.

- **An app on this computer** uses the `localhost` URL
- **A cloud app** needs a reachable **https** address

[Tailscale HTTPS](../../user/remote-access.md#tailscale-https) **gives one**.

## Agents without a browser

A headless agent signs in at **`/mcp`**, like any client.
Approve it with a **pairing code** from `rsicode auth pairing create`; see [Approve access](../../user/outside-agents.md#approve-access-and-permissions).
