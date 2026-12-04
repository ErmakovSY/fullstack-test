/** Full-page navigation (hosted checkout). Wrapped so tests can observe it. */
export const browserLocation = {
  assign(url: string): void {
    window.location.assign(url);
  },
};
