# Relay business inbox prototype

Download inbox.html and open it in Chrome. No server, signup, API key or installation is required. Use sample data only. Changes are browser-local and may be lost when local storage is disabled or cleared. Reset demo replaces local edits.

Try searching for 1459, assigning the ticket to Arun, writing a draft, resolving it and filtering by Resolved. No messages are sent. The sample agents do not share a backend.

## Release gates

1. Validate the workflow with fictional orders. Run node business/workflow.test.cjs. With repository dependencies and Chrome installed, set CHROME_PATH to the browser executable and run node business/check.cjs in an isolated test environment.
2. Build an authenticated company workspace with server-side tenant isolation, roles, concurrent edits, audit history, retention and deletion tests. Use a simulated messaging provider. Keep personal sessions and production secrets out of this project.
3. Test Meta Cloud API separately with a test number, signed webhooks, duplicate event handling, delivery statuses, opt-outs and template rules. Verify permissions and onboarding requirements before accepting customers. No partnership or approval is implied.
