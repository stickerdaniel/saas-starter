import type { TextStreamPart, ToolSet } from 'ai';
import * as Duration from 'effect/Duration';

const MODEL_SILENCE_LIMIT_MS = Duration.toMillis(Duration.minutes(1));

export function limitModelSilence() {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const stop = () => {
		clearTimeout(timer);
		timer = undefined;
	};
	const wait = () => {
		stop();
		timer = setTimeout(
			() => controller.abort(new DOMException('The model fell silent', 'TimeoutError')),
			MODEL_SILENCE_LIMIT_MS
		);
	};

	const watchParts = <Tools extends ToolSet>() =>
		new TransformStream<TextStreamPart<Tools>, TextStreamPart<Tools>>({
			transform(part, controller) {
				if (timer !== undefined) wait();
				controller.enqueue(part);
			}
		});

	return {
		stop,
		watchParts,
		callOptions: {
			abortSignal: controller.signal,
			onLanguageModelCallStart: wait,
			onLanguageModelCallEnd: stop
		}
	};
}
