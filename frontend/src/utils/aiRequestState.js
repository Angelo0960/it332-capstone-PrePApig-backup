export const isCurrentAiRequest = (controller, activeController) => Boolean(
  controller
  && activeController === controller
  && !controller.signal.aborted
);
