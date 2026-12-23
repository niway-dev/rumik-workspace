//! The two sides of the HTTP exchange, with no network: how a request to each provider is built, and
//! how its streamed answer (server-sent events, or newline-delimited JSON for Ollama) is decoded into
//! text. Both are pure, so the tests feed them recorded shapes, split at any byte.

use serde_json::{json, Value};

use super::error::AiError;
use super::provider::ProviderKind;

/// The most output tokens a request may ask for. The text is also capped at 256 KiB by the service.
pub const MAX_OUTPUT_TOKENS: u32 = 16_384;
/// One event or line longer than this is a misbehaving server, not an answer.
pub const MAX_LINE_BYTES: usize = 1024 * 1024;
const MAX_ERROR_CHARS: usize = 300;

/// What goes on the wire. The key sits in a header value only here, and `Debug` prints neither the
/// header values nor the body, so a log line or a failed assertion never shows a key or a note.
pub struct HttpRequest {
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: String,
}

impl std::fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpRequest")
            .field("url", &self.url)
            .field(
                "headers",
                &self
                    .headers
                    .iter()
                    .map(|(name, _)| *name)
                    .collect::<Vec<_>>(),
            )
            .field("body_bytes", &self.body.len())
            .finish()
    }
}

/// A Gemini model is a path segment: `models/` is optional, and nothing that could change the path
/// is accepted.
fn gemini_model(model: &str) -> Result<&str, AiError> {
    let model = model.strip_prefix("models/").unwrap_or(model);
    if model.is_empty()
        || !model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(AiError::InvalidRequest(
            "A Gemini model name uses letters, digits and . _ - only.".to_string(),
        ));
    }
    Ok(model)
}

/// One user turn carrying the whole prompt. The prompt already holds the instructions and the
/// fenced note text, so the request adds no system prompt of its own and enables no tool.
pub fn build_request(
    kind: ProviderKind,
    base: &str,
    model: &str,
    key: Option<&str>,
    prompt: &str,
) -> Result<HttpRequest, AiError> {
    let base = base.trim_end_matches('/');
    let json_header = ("content-type", "application/json".to_string());
    let request = match kind {
        ProviderKind::Anthropic => HttpRequest {
            url: format!("{base}/v1/messages"),
            headers: vec![
                json_header,
                ("anthropic-version", "2023-06-01".to_string()),
                ("x-api-key", key.ok_or(AiError::MissingKey)?.to_string()),
            ],
            body: json!({
                "model": model,
                "max_tokens": MAX_OUTPUT_TOKENS,
                "stream": true,
                "messages": [{ "role": "user", "content": prompt }],
            })
            .to_string(),
        },
        ProviderKind::Openai | ProviderKind::OpenaiCompatible => HttpRequest {
            url: format!("{base}/chat/completions"),
            headers: vec![
                json_header,
                (
                    "authorization",
                    format!("Bearer {}", key.ok_or(AiError::MissingKey)?),
                ),
            ],
            body: json!({
                "model": model,
                "stream": true,
                "messages": [{ "role": "user", "content": prompt }],
            })
            .to_string(),
        },
        ProviderKind::Gemini => HttpRequest {
            // The key goes in a header, never the query string, so it cannot land in a URL log.
            url: format!(
                "{base}/v1beta/models/{}:streamGenerateContent?alt=sse",
                gemini_model(model)?
            ),
            headers: vec![
                json_header,
                (
                    "x-goog-api-key",
                    key.ok_or(AiError::MissingKey)?.to_string(),
                ),
            ],
            body: json!({
                "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
                "generationConfig": { "maxOutputTokens": MAX_OUTPUT_TOKENS },
            })
            .to_string(),
        },
        ProviderKind::Ollama => {
            let mut headers = vec![json_header];
            if let Some(key) = key {
                headers.push(("authorization", format!("Bearer {key}")));
            }
            HttpRequest {
                url: format!("{base}/api/chat"),
                headers,
                body: json!({
                    "model": model,
                    "stream": true,
                    "options": { "num_predict": MAX_OUTPUT_TOKENS },
                    "messages": [{ "role": "user", "content": prompt }],
                })
                .to_string(),
            }
        }
    };
    Ok(request)
}

/// One decoded step of an answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    Text(String),
    /// The provider said the answer is complete.
    Done,
    /// The provider reported an error, or the stream is unusable. After it, nothing else is decoded.
    Fail(String),
}

/// Turns the bytes of a response body into [`Step`]s. Feed it chunks of any size.
pub struct StreamDecoder {
    kind: ProviderKind,
    buffer: Vec<u8>,
    /// The `data:` lines of the SSE event being read, joined by `\n` and held to
    /// [`MAX_LINE_BYTES`]; `None` until the event has one.
    data: Option<String>,
    closed: bool,
    /// The provider reported a normal finish, but its protocol has no end marker (Gemini, and the
    /// OpenAI servers that omit `[DONE]`).
    finished: bool,
}

impl StreamDecoder {
    pub fn new(kind: ProviderKind) -> Self {
        Self {
            kind,
            buffer: Vec::new(),
            data: None,
            closed: false,
            finished: false,
        }
    }

    fn ndjson(&self) -> bool {
        self.kind == ProviderKind::Ollama
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Vec<Step> {
        let mut steps = Vec::new();
        if self.closed {
            return steps;
        }
        self.buffer.extend_from_slice(bytes);
        // Taken out so complete lines are read in place and removed once.
        let mut buffer = std::mem::take(&mut self.buffer);
        let mut start = 0;
        while let Some(length) = buffer[start..].iter().position(|b| *b == b'\n') {
            let line = without_cr(&buffer[start..start + length]);
            start += length + 1;
            if line.len() > MAX_LINE_BYTES {
                self.fail_long_line(&mut steps);
            } else {
                self.line(line, &mut steps);
            }
            if self.closed {
                return steps;
            }
        }
        buffer.drain(..start);
        // The CR of a CRLF whose LF has not arrived is not part of the line.
        if without_cr(&buffer).len() > MAX_LINE_BYTES {
            self.fail_long_line(&mut steps);
        } else {
            self.buffer = buffer;
        }
        steps
    }

    /// The body ended. A complete answer needs the provider's end marker; a body that stops without
    /// one was cut off, and a cut-off answer is never offered as complete.
    pub fn finish(&mut self) -> Vec<Step> {
        let mut steps = Vec::new();
        if self.closed {
            return steps;
        }
        if !self.buffer.is_empty() {
            let line = std::mem::take(&mut self.buffer);
            self.line(&line, &mut steps);
        }
        if !self.closed && !self.ndjson() {
            self.dispatch_event(&mut steps);
        }
        if !self.closed {
            let step = if self.finished {
                Step::Done
            } else {
                Step::Fail("The answer ended before the provider finished it.".to_string())
            };
            self.close_with(&mut steps, step);
        }
        steps
    }

    fn close_with(&mut self, steps: &mut Vec<Step>, step: Step) {
        self.closed = true;
        self.buffer.clear();
        self.data = None;
        steps.push(step);
    }

    fn fail_long_line(&mut self, steps: &mut Vec<Step>) {
        self.close_with(
            steps,
            Step::Fail("The provider sent a line that is too long.".to_string()),
        );
    }

    fn line(&mut self, line: &[u8], steps: &mut Vec<Step>) {
        let text = String::from_utf8_lossy(line);
        if self.ndjson() {
            if !text.trim().is_empty() {
                self.payload(&text, steps);
            }
            return;
        }
        if text.is_empty() {
            self.dispatch_event(steps);
        } else if let Some(rest) = text.strip_prefix("data:") {
            self.data_line(rest.strip_prefix(' ').unwrap_or(rest), steps);
        }
        // Comments (`:`), `event:`, `id:` and `retry:` carry nothing this decoder needs: every
        // provider repeats the event type inside its JSON.
    }

    fn data_line(&mut self, line: &str, steps: &mut Vec<Step>) {
        // The `\n` that joins two lines counts too, or empty lines would grow without a limit.
        let before = self.data.as_ref().map_or(0, |data| data.len() + 1);
        if before + line.len() > MAX_LINE_BYTES {
            self.close_with(
                steps,
                Step::Fail("The provider sent an event that is too long.".to_string()),
            );
            return;
        }
        match &mut self.data {
            Some(data) => {
                data.push('\n');
                data.push_str(line);
            }
            None => self.data = Some(line.to_string()),
        }
    }

    fn dispatch_event(&mut self, steps: &mut Vec<Step>) {
        if let Some(data) = self.data.take() {
            self.payload(&data, steps);
        }
    }

    fn payload(&mut self, data: &str, steps: &mut Vec<Step>) {
        if data.trim() == "[DONE]" {
            self.close_with(steps, Step::Done);
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            self.close_with(
                steps,
                Step::Fail("The provider sent an answer that is not valid JSON.".to_string()),
            );
            return;
        };
        if let Some(message) = error_message(&value) {
            self.close_with(steps, Step::Fail(message));
            return;
        }
        let outcome = match self.kind {
            ProviderKind::Anthropic => anthropic(&value),
            ProviderKind::Openai | ProviderKind::OpenaiCompatible => openai(&value),
            ProviderKind::Gemini => gemini(&value),
            ProviderKind::Ollama => ollama(&value),
        };
        match outcome {
            Outcome::Text(text) => {
                if !text.is_empty() {
                    steps.push(Step::Text(text));
                }
            }
            Outcome::Finished(text) => {
                if !text.is_empty() {
                    steps.push(Step::Text(text));
                }
                self.finished = true;
            }
            Outcome::Done(text) => {
                if !text.is_empty() {
                    steps.push(Step::Text(text));
                }
                self.close_with(steps, Step::Done);
            }
            Outcome::Fail(message) => self.close_with(steps, Step::Fail(message)),
            Outcome::Nothing => {}
        }
    }
}

fn without_cr(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\r").unwrap_or(line)
}

enum Outcome {
    Text(String),
    /// Text, and the provider reported a normal finish; the end of the body completes the answer.
    Finished(String),
    /// Text, and the protocol's own end marker.
    Done(String),
    Fail(String),
    Nothing,
}

/// The provider's own message, whole. It is not clipped here: the service removes the key from the
/// complete text first and clips after, so a key longer than the clip, or one that crosses its
/// edge, cannot leave a fragment behind.
fn error_message(value: &Value) -> Option<String> {
    let error = value.get("error")?;
    let message = match error {
        Value::String(text) => text.as_str(),
        other => other
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The provider reported an error."),
    };
    Some(message.to_string())
}

/// The provider's error message from the body of a non-2xx answer, when it has one.
pub fn error_message_of_body(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    // Gemini wraps its error in a one-element array.
    let value = match &value {
        Value::Array(items) => items.first()?.clone(),
        _ => value,
    };
    error_message(&value)
}

/// Readable and short: no control characters, at most 300 characters. Apply it after the key has
/// been removed.
pub fn clip_message(message: &str) -> String {
    let message: String = message.chars().filter(|c| !c.is_control()).collect();
    let mut out: String = message.chars().take(MAX_ERROR_CHARS).collect();
    if message.chars().count() > MAX_ERROR_CHARS {
        out.push('…');
    }
    out
}

fn limit() -> Outcome {
    Outcome::Fail("The model stopped at its output limit before it finished.".to_string())
}

fn anthropic(value: &Value) -> Outcome {
    match value.get("type").and_then(Value::as_str) {
        Some("content_block_delta") => {
            let delta = &value["delta"];
            match (delta.get("type").and_then(Value::as_str), delta.get("text")) {
                (Some("text_delta"), Some(Value::String(text))) => Outcome::Text(text.clone()),
                _ => Outcome::Nothing,
            }
        }
        Some("message_delta") => match value["delta"]["stop_reason"].as_str() {
            Some("max_tokens") => limit(),
            Some("refusal") => Outcome::Fail("The model declined to answer.".to_string()),
            _ => Outcome::Nothing,
        },
        Some("message_stop") => Outcome::Done(String::new()),
        _ => Outcome::Nothing,
    }
}

fn openai(value: &Value) -> Outcome {
    let choice = &value["choices"][0];
    let text = choice["delta"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    match choice["finish_reason"].as_str() {
        Some("length") => limit(),
        Some("content_filter") => {
            Outcome::Fail("The provider's content filter stopped the answer.".to_string())
        }
        Some(_) => Outcome::Finished(text),
        None => Outcome::Text(text),
    }
}

fn gemini(value: &Value) -> Outcome {
    if let Some(reason) = value["promptFeedback"]["blockReason"].as_str() {
        return Outcome::Fail(format!("The provider blocked the request ({reason})."));
    }
    let candidate = &value["candidates"][0];
    let mut text = String::new();
    if let Some(parts) = candidate["content"]["parts"].as_array() {
        for part in parts {
            if part["thought"].as_bool() == Some(true) {
                continue;
            }
            if let Some(piece) = part["text"].as_str() {
                text.push_str(piece);
            }
        }
    }
    match candidate["finishReason"].as_str() {
        None | Some("FINISH_REASON_UNSPECIFIED") => Outcome::Text(text),
        Some("STOP") => Outcome::Finished(text),
        Some("MAX_TOKENS") => limit(),
        Some(reason) => Outcome::Fail(format!("The provider stopped the answer ({reason}).")),
    }
}

fn ollama(value: &Value) -> Outcome {
    let text = value["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if value["done"].as_bool() == Some(true) {
        return match value["done_reason"].as_str() {
            Some("length") => limit(),
            _ => Outcome::Done(text),
        };
    }
    Outcome::Text(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(kind: ProviderKind, body: &str, split: usize) -> Vec<Step> {
        let mut decoder = StreamDecoder::new(kind);
        let mut steps = Vec::new();
        for chunk in body.as_bytes().chunks(split.max(1)) {
            steps.extend(decoder.feed(chunk));
        }
        steps.extend(decoder.finish());
        steps
    }

    /// Joined text and how the stream ended.
    fn outcome(steps: &[Step]) -> (String, Option<Step>) {
        let mut text = String::new();
        let mut end = None;
        for step in steps {
            match step {
                Step::Text(piece) => text.push_str(piece),
                other => end = Some(other.clone()),
            }
        }
        (text, end)
    }

    const ANTHROPIC: &str = "\
event: message_start
data: {\"type\":\"message_start\",\"message\":{\"id\":\"m\"}}

event: ping
data: {\"type\":\"ping\"}

event: content_block_delta
data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hel\"}}

event: content_block_delta
data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"hmm\"}}

event: content_block_delta
data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"lo\"}}

event: message_delta
data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}

event: message_stop
data: {\"type\":\"message_stop\"}

";

    const OPENAI: &str = "\
data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}

data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}

data: {\"choices\":[{\"delta\":{\"content\":\"lo\"},\"finish_reason\":null}]}

data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}

data: [DONE]

";

    const GEMINI: &str = "\
data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hel\"}]}}]}

data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"lo\"}]},\"finishReason\":\"STOP\"}]}

";

    const OLLAMA: &str = "\
{\"message\":{\"role\":\"assistant\",\"content\":\"Hel\"},\"done\":false}
{\"message\":{\"role\":\"assistant\",\"content\":\"lo\"},\"done\":false}
{\"message\":{\"role\":\"assistant\",\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\"}
";

    #[test]
    fn each_provider_decodes_to_the_same_text_at_every_chunk_size() {
        for (kind, body) in [
            (ProviderKind::Anthropic, ANTHROPIC),
            (ProviderKind::Openai, OPENAI),
            (ProviderKind::OpenaiCompatible, OPENAI),
            (ProviderKind::Gemini, GEMINI),
            (ProviderKind::Ollama, OLLAMA),
        ] {
            for split in [1, 2, 3, 7, 64, body.len()] {
                let (text, end) = outcome(&decode(kind, body, split));
                assert_eq!(text, "Hello", "{kind:?} split {split}");
                assert_eq!(end, Some(Step::Done), "{kind:?} split {split}");
            }
        }
    }

    #[test]
    fn crlf_comments_and_multiline_data_are_read() {
        let body = ": keep-alive\r\n\r\ndata: {\"choices\":[{\"delta\":\r\ndata: {\"content\":\"A\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n";
        let (text, end) = outcome(&decode(ProviderKind::Openai, body, 5));
        assert_eq!(text, "A");
        assert_eq!(end, Some(Step::Done));
    }

    #[test]
    fn multibyte_text_split_across_chunks_survives() {
        let body =
            "data: {\"choices\":[{\"delta\":{\"content\":\"día ✓ 日本\"}}]}\n\ndata: [DONE]\n\n";
        let (text, _) = outcome(&decode(ProviderKind::Openai, body, 1));
        assert_eq!(text, "día ✓ 日本");
    }

    #[test]
    fn a_body_that_stops_without_the_end_marker_is_a_failure() {
        for (kind, body) in [
            (
                ProviderKind::Anthropic,
                &ANTHROPIC[..ANTHROPIC.find("event: message_delta").unwrap()],
            ),
            (
                ProviderKind::Openai,
                &OPENAI[..OPENAI.find("data: {\"choices\":[{\"delta\":{},").unwrap()],
            ),
            (
                ProviderKind::Gemini,
                &GEMINI[..GEMINI.rfind("data:").unwrap()],
            ),
            (
                ProviderKind::Ollama,
                &OLLAMA[..OLLAMA.rfind("{\"message\"").unwrap()],
            ),
        ] {
            let (text, end) = outcome(&decode(kind, body, 9));
            assert!(!text.is_empty(), "{kind:?}");
            assert!(matches!(end, Some(Step::Fail(_))), "{kind:?} ended {end:?}");
        }
    }

    #[test]
    fn a_normal_finish_without_done_completes_at_the_end_of_the_body() {
        let body = OPENAI.replace("data: [DONE]\n\n", "");
        let (text, end) = outcome(&decode(ProviderKind::OpenaiCompatible, &body, 11));
        assert_eq!(text, "Hello");
        assert_eq!(end, Some(Step::Done));
    }

    #[test]
    fn an_output_limit_or_a_filter_is_a_failure_not_a_short_answer() {
        let anthropic = "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\ndata: {\"type\":\"message_stop\"}\n\n";
        let openai = "data: {\"choices\":[{\"delta\":{\"content\":\"x\"},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n";
        let gemini = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"x\"}]},\"finishReason\":\"MAX_TOKENS\"}]}\n\n";
        let gemini_safety = "data: {\"candidates\":[{\"finishReason\":\"SAFETY\"}]}\n\n";
        let ollama = "{\"message\":{\"content\":\"x\"},\"done\":true,\"done_reason\":\"length\"}\n";
        for (kind, body) in [
            (ProviderKind::Anthropic, anthropic),
            (ProviderKind::Openai, openai),
            (ProviderKind::Gemini, gemini),
            (ProviderKind::Gemini, gemini_safety),
            (ProviderKind::Ollama, ollama),
        ] {
            let (_, end) = outcome(&decode(kind, body, 6));
            assert!(matches!(end, Some(Step::Fail(_))), "{kind:?} ended {end:?}");
        }
    }

    #[test]
    fn a_provider_error_event_fails_with_its_whole_message_and_clipping_is_separate() {
        let long = "e".repeat(1000);
        let body = format!("data: {{\"error\":{{\"message\":\"bad\\nkey {long}\"}}}}\n\n");
        let (_, end) = outcome(&decode(ProviderKind::Openai, &body, 13));
        let Some(Step::Fail(message)) = end else {
            panic!("expected a failure")
        };
        // Whole, so the service can remove a key of any length before it clips.
        assert_eq!(message.chars().count(), "bad\nkey ".len() + 1000);
        let clipped = clip_message(&message);
        assert!(clipped.starts_with("badkey "));
        assert!(clipped.chars().count() <= MAX_ERROR_CHARS + 1);
        assert!(!clipped.contains('\n'));
        let (_, end) = outcome(&decode(
            ProviderKind::Anthropic,
            "data: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}\n\n",
            3,
        ));
        assert_eq!(end, Some(Step::Fail("Overloaded".to_string())));
        let (_, end) = outcome(&decode(
            ProviderKind::Ollama,
            "{\"error\":\"model not found\"}\n",
            3,
        ));
        assert_eq!(end, Some(Step::Fail("model not found".to_string())));
    }

    #[test]
    fn nothing_is_decoded_after_the_stream_closed() {
        let body =
            format!("{OPENAI}data: {{\"choices\":[{{\"delta\":{{\"content\":\"late\"}}}}]}}\n\n");
        let (text, end) = outcome(&decode(ProviderKind::Openai, &body, 4));
        assert_eq!(text, "Hello");
        assert_eq!(end, Some(Step::Done));
    }

    #[test]
    fn invalid_json_and_an_overlong_line_fail_the_stream() {
        let (_, end) = outcome(&decode(ProviderKind::Openai, "data: {not json\n\n", 5));
        assert!(matches!(end, Some(Step::Fail(_))));
        let mut decoder = StreamDecoder::new(ProviderKind::Openai);
        let mut steps = decoder.feed(b"data: ");
        steps.extend(decoder.feed(&vec![b'x'; MAX_LINE_BYTES + 1]));
        assert!(matches!(steps.last(), Some(Step::Fail(_))));
        assert!(decoder.feed(b"more").is_empty());
    }

    #[test]
    fn a_complete_line_is_bounded_like_an_unterminated_one() {
        let at_limit = format!(":{}", "x".repeat(MAX_LINE_BYTES - 1));
        for ending in ["\n", "\r\n"] {
            let body = format!("{at_limit}{ending}data: [DONE]{ending}{ending}");
            for split in [MAX_LINE_BYTES + 1, body.len()] {
                let (_, end) = outcome(&decode(ProviderKind::Openai, &body, split));
                assert_eq!(end, Some(Step::Done), "{ending:?} split {split}");
            }
        }
        // One byte over, in one chunk, with its newline: refused before it is processed.
        let mut decoder = StreamDecoder::new(ProviderKind::Openai);
        let steps = decoder.feed(format!("{at_limit}x\ndata: [DONE]\n\n").as_bytes());
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(matches!(steps[0], Step::Fail(_)), "{steps:?}");
    }

    #[test]
    fn the_data_lines_of_one_event_are_bounded_with_their_separators() {
        let json = "{\"choices\":[{\"delta\":{\"content\":\"A\"}}]}";
        // The joined event is the JSON, one "\n", and the padding.
        let padding = MAX_LINE_BYTES - json.len() - 1;
        let event = |extra: usize| {
            format!(
                "data: {json}\ndata: {}\n\ndata: [DONE]\n\n",
                " ".repeat(padding + extra)
            )
        };
        let (text, end) = outcome(&decode(ProviderKind::Openai, &event(0), 4096));
        assert_eq!((text.as_str(), end), ("A", Some(Step::Done)));
        let (text, end) = outcome(&decode(ProviderKind::Openai, &event(1), 4096));
        assert_eq!(text, "");
        assert!(matches!(end, Some(Step::Fail(_))), "ended {end:?}");
    }

    #[test]
    fn a_flood_of_empty_data_lines_fails_without_waiting_for_the_event_to_end() {
        let mut decoder = StreamDecoder::new(ProviderKind::Openai);
        let flood = "data:\n".repeat(MAX_LINE_BYTES + 2);
        let mut steps = Vec::new();
        for chunk in flood.as_bytes().chunks(4096) {
            steps.extend(decoder.feed(chunk));
        }
        assert!(matches!(steps.as_slice(), [Step::Fail(_)]), "{steps:?}");
    }

    #[test]
    fn requests_have_the_documented_shape_and_hide_the_key_from_debug() {
        let key = "sk-test-0123456789";
        let anthropic = build_request(
            ProviderKind::Anthropic,
            "https://api.anthropic.com/",
            "claude-x",
            Some(key),
            "hi",
        )
        .unwrap();
        assert_eq!(anthropic.url, "https://api.anthropic.com/v1/messages");
        assert!(anthropic
            .headers
            .iter()
            .any(|(n, v)| *n == "x-api-key" && v == key));
        let openai = build_request(
            ProviderKind::Openai,
            "https://api.openai.com/v1",
            "gpt-x",
            Some(key),
            "hi",
        )
        .unwrap();
        assert_eq!(openai.url, "https://api.openai.com/v1/chat/completions");
        assert!(openai
            .headers
            .iter()
            .any(|(n, v)| *n == "authorization" && v == &format!("Bearer {key}")));
        let gemini = build_request(
            ProviderKind::Gemini,
            "https://generativelanguage.googleapis.com",
            "models/gemini-x",
            Some(key),
            "hi",
        )
        .unwrap();
        assert_eq!(gemini.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse");
        assert!(
            !gemini.url.contains(key),
            "the key must never be in the URL"
        );
        let ollama = build_request(
            ProviderKind::Ollama,
            "http://127.0.0.1:11434",
            "llama3.2:3b",
            None,
            "hi",
        )
        .unwrap();
        assert_eq!(ollama.url, "http://127.0.0.1:11434/api/chat");
        assert!(ollama.headers.iter().all(|(n, _)| *n != "authorization"));
        for request in [&anthropic, &openai, &gemini, &ollama] {
            let shown = format!("{request:?}");
            assert!(!shown.contains(key) && !shown.contains("\"hi\""), "{shown}");
            let body: Value = serde_json::from_str(&request.body).unwrap();
            // No tool, system prompt or function definition rides along.
            assert!(body.get("tools").is_none() && body.get("system").is_none());
        }
        assert_eq!(
            build_request(ProviderKind::Openai, "https://x.test", "m", None, "hi").unwrap_err(),
            AiError::MissingKey
        );
    }

    #[test]
    fn a_gemini_model_cannot_change_the_path() {
        for bad in ["../x", "a/b", "a:b", "", "models/"] {
            assert!(
                build_request(ProviderKind::Gemini, "https://x.test", bad, Some("k"), "hi")
                    .is_err(),
                "{bad}"
            );
        }
    }
}
