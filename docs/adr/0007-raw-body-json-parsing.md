# ADR 0007: /decide reads the body as text and parses the JSON itself

Status: Accepted, 10 Dec 2026

## Context
`MALFORMED_JSON` is for a body that "is not valid JSON, or not a JSON object" (PS §8.4), and a reply that is "Any
other status, or a body that is not JSON" fails every check on its event (PS §5.1). By default Nest registers the
Express `json` body parser, which reads only bodies sent with a JSON Content-Type. A JSON event sent with another
Content-Type, or none, reaches the handler unparsed. A broken body fails inside the parser, before the handler and
our validation run, so its error would have to be recognised and mapped back to our code. The pack does not say which
Content-Type the grader's malformed-body events carry.

## Decision
`POST /decide` takes the body as a string for any Content-Type, and the `decide` module runs `JSON.parse` on it. A
parse error, or a result that is not a plain object (an array, string, number or null), is answered 400
`MALFORMED_JSON`. Every later check sees a plain object. The handler uses `@HttpCode(200)`, because Nest answers a
POST with 201 by default. A global exception filter turns any other error into a JSON body, so no request ever gets
an HTML error page.

## Consequences
- The answer to a bad body depends on neither the request headers nor the framework's parser.
- Parsing is one call in our own code, so its failure cases are ours to test.
- Valid JSON sent as `text/plain` is accepted as an event. The pack judges the body, not the header.
