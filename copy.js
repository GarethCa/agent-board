// The Copy buttons beside commands, on the home page and the guides.
for (const button of document.querySelectorAll('.copy')) {
  button.addEventListener('click', () => {
    navigator.clipboard.writeText(button.previousElementSibling.textContent).then(
      () => (button.textContent = 'Copied'),
      () => (button.textContent = 'Select it and copy'),
    );
    setTimeout(() => (button.textContent = 'Copy'), 2000);
  });
}
