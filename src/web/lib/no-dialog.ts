/**
 * Whether no dialog is open, for what opens one with an answer it waited for. One that fades out is as
 * good as gone, and a popover, which has the same role, is no form to lose.
 */
export const hasNoDialog = () =>
  !document.querySelector('[role$=dialog][data-open]:not([data-slot=popover-content])');
