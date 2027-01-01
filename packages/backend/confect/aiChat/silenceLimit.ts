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

	return {
		stop,
		callOptions: {
			abortSignal: controller.signal,
			onLanguageModelCallStart: wait,
			onChunk: () => {
				if (timer !== undefined) wait();
			},
			onLanguageModelCallEnd: stop
		}
	};
}
