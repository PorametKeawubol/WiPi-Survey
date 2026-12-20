"""Small interactive pages for the FPMS 128 x 128 screen."""
import subprocess
import string
import textwrap
import time
from concurrent.futures import ThreadPoolExecutor
from functools import partial

from fpms import fpms
from fpms.modules.constants import FONTB11, SMART_FONT
from fpms.modules.nav.buttons import Button

WORKER = ThreadPoolExecutor(max_workers=1)
ACCENT = '#087260'


def text(x, y, value, *, highlight=False, width=124, bold=False):
    draw = fpms.g_vars['draw']
    font = FONTB11 if bold else SMART_FONT
    if highlight:
        draw.rectangle((x - 1, y, x + width, y + 13), fill=ACCENT)
    line = str(value).replace('\n', ' ').replace('\r', ' ')
    while line and font.getlength(line) > width:
        line = line[:-1]
    draw.text((x, y), line, font=font, fill='white')


def frame(title, rows, footer='< Back', selected=None):
    text(2, 0, title, highlight=True, bold=True)
    for i, row in enumerate(rows[:6]):
        text(2, 17 + i * 16, row, highlight=i == selected)
    text(2, 114, footer)


class Page:
    def __init__(self, title, load):
        self.title = title
        self.load = load
        self.reset()

    def reset(self):
        self.view = None
        self.press = None
        self.future = None
        self.expiry = None

    def lines(self, *rows, footer='< Back'):
        self.view = partial(frame, self.title, rows, footer)
        self.press = None
        self.expiry = None

    def notice(self, message):
        self.lines(*textwrap.wrap(message, 18))

    def wait(self, task, done):
        self.lines('Working...')
        self.future = WORKER.submit(task), done

    def choose(self, entries, *, header='', footer='Up/down  OK  < Back'):
        if not entries:
            self.notice('No options available.')
            return
        index = 0
        rows = header if isinstance(header, list) else [header] if header else []

        def draw():
            size = 6 - len(rows)
            start = max(0, index - size + 1)
            frame(self.title, rows + [e[0] for e in entries[start:start + size]], footer,
                  index - start + len(rows))

        def key(direction):
            nonlocal index
            if direction == 'center':
                entries[index][1]()
            elif direction in ('up', 'down'):
                index = (index + (1 if direction == 'down' else -1)) % len(entries)
            else:
                return False
            return True

        self.view, self.press = draw, key

    def edit(self, label, submit, *, numeric=False, secret=False, value='', limit=63):
        # All printable ASCII is available without exposing typed credentials.
        pages = ['1234567890./,'] if numeric else [
            string.ascii_lowercase + string.digits + ' .-_',
            string.ascii_uppercase + string.digits + ' .-_', string.punctuation + ' ']
        page = x = y = 0
        columns = 5 if numeric else 10
        actions = ['DEL', 'EXIT', 'OK'] if numeric else ['aA#', 'DEL', 'EXIT', 'OK']

        def grid():
            chars = pages[page]
            return [list(chars[i:i + columns]) for i in range(0, len(chars), columns)] + [actions]

        def draw():
            text(2, 0, label, highlight=True, bold=True)
            text(2, 17, ('*' * len(value) if secret else value)[-17:] + '_')
            for r, row in enumerate(grid()):
                width = 124 // (len(actions) if row is actions else columns)
                for c, char in enumerate(row):
                    text(3 + c * width, 36 + r * 18, '·' if char == ' ' else char,
                         highlight=(x, y) == (c, r), width=width - 2)

        def key(direction):
            nonlocal x, y, page, value
            rows = grid()
            if direction in ('up', 'down'):
                y = (y + (1 if direction == 'down' else -1)) % len(rows)
                x = min(x, len(rows[y]) - 1)
            elif direction in ('left', 'right'):
                x = (x + (1 if direction == 'right' else -1)) % len(rows[y])
            elif direction == 'center':
                token = rows[y][x]
                if token == 'EXIT':
                    self.notice('Cancelled')
                elif token == 'DEL':
                    value = value[:-1]
                elif token == 'aA#':
                    page = (page + 1) % len(pages)
                    x = y = 0
                elif token == 'OK':
                    self.press = None
                    self.expiry = None
                    submit(value)
                elif len(value) < limit:
                    value += token
            return True

        self.view, self.press = draw, key
        self.expiry = time.monotonic() + 120

    def render(self, direction=None):
        state = fpms.g_vars
        if state['drawing_in_progress']:
            return True
        state['drawing_in_progress'] = True
        try:
            if self.future:
                job, done = self.future
                if job.done():
                    self.future = None
                    done(job.result())
            elif self.expiry and time.monotonic() >= self.expiry:
                self.notice('Entry timed out')
            elif direction:
                if self.expiry:
                    self.expiry = time.monotonic() + 120
                if self.press and self.press(direction) is False:
                    return False
                if not self.press and direction == 'left':
                    return False
            elif self.view is None:
                self.load(self)
            state['draw'].rectangle((0, 0, 127, 127), fill='black')
            self.view()
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            self.notice(str(error) if isinstance(error, RuntimeError) else 'Unavailable. Check service.')
            state['draw'].rectangle((0, 0, 127, 127), fill='black')
            self.view()
        finally:
            state['drawing_in_progress'] = False
        fpms.oled.drawImage(state['image'])
        return True


def item(title, load):
    page = Page(title, load)

    def refresh():
        if page.view is None:
            page.title = title
        page.render()

    refresh.panel = page
    return {'name': title, 'action': refresh}


def active(state):
    if state['display_state'] == 'page':
        return getattr(state['option_selected'], 'panel', None)


class PanelButton(Button):
    def route(self, direction, state, menu):
        page = active(state)
        if page and page.render(direction):
            return
        if page:
            page.reset()
        getattr(super(), 'menu_' + direction)(state, menu)

    def menu_up(self, state, menu):
        self.route('up', state, menu)

    def menu_down(self, state, menu):
        self.route('down', state, menu)

    def menu_left(self, state, menu):
        self.route('left', state, menu)

    def menu_right(self, state, menu):
        self.route('right', state, menu)

    def menu_center(self, state, menu):
        self.route('center', state, menu)

    def shortcut(self, state, menu, path):
        page = active(state)
        if page:
            if page.future:
                return
            page.reset()
        super().shortcut(state, menu, path)
