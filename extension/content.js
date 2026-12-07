// Makes <a href="bzz://…"> links work. Browsers hand unknown schemes to the
// operating system, so a click on one normally does nothing. This script does
// nothing at all on pages without such links.
(() => {
  const onClick = (event) => {
    if (event.type === 'click' ? event.button !== 0 : event.button !== 1) return;
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement);
    if (!link || !/^bzz:/i.test(link.href)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    chrome.runtime.sendMessage({
      type: 'open-bzz',
      href: link.href,
      newTab: event.type === 'auxclick' || event.ctrlKey || event.metaKey || event.shiftKey || link.target === '_blank' || window !== window.top,
    });
  };

  addEventListener('click', onClick, true);
  addEventListener('auxclick', onClick, true);
})();
