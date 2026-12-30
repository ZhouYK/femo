import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { renderToString } from 'react-dom/server';
import { createStore, useModel } from '../../src';
import { reactMajor } from '../utils/react';

test('hydrate the existing DOM from a snapshot without repeating the first request', async () => {
  const load = jest.fn(async () => 'Alex');
  const server = createStore({ name: '' });
  await server.models.name(load());
  let ready!: () => void;
  const hydrated = new Promise<void>((resolve) => { ready = resolve; });
  const User = ({ store }: { store: typeof server }) => {
    const [name] = useModel(store.models.name, load, [], { autoLoad: false });
    React.useEffect(() => { ready(); }, []);
    return <p>{name}</p>;
  };
  const container = document.createElement('div');
  container.innerHTML = renderToString(<User store={server} />);
  const node = container.firstChild;
  const client = createStore<{ name: string }>(JSON.parse(server.serialize()));
  const app = <User store={client} />;
  const errors = jest.fn();
  const root = reactMajor >= 18
    ? require('react-dom/client').hydrateRoot(container, app, { onRecoverableError: errors })
    : null;
  if (!root) (ReactDOM as any).hydrate(app, container);
  try {
    await hydrated;
    expect(container.firstChild).toBe(node);
    expect(container.textContent).toBe('Alex');
    expect(errors).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    if (root) root.unmount();
    else (ReactDOM as any).unmountComponentAtNode(container);
  }
});

test('copy nested initial state and round-trip JSON, including special keys', () => {
  const data = JSON.parse('{"__proto__":1,"constructor":false,"items":[null,{"value":0}]}');
  const first = createStore(data);
  const second = createStore(data);
  first.models.items()[1].value = 2;
  expect(data.items[1].value).toBe(0);
  expect(second.models.items()[1].value).toBe(0);
  expect(JSON.parse(second.serialize())).toEqual(data);
  const client = createStore(JSON.parse(first.serialize()));
  expect(client.models.items()[1].value).toBe(2);
  expect(client.models.__proto__()).toBe(1);
  expect(client.models.constructor()).toBe(false);
});

test('reject non-JSON data both on creation and after updates', () => {
  const circular: any = {};
  circular.self = circular;
  const invalid = [
    undefined, NaN, Infinity, -0, BigInt(1), () => 0, Symbol('key'), new Date(), circular, Array(2),
    { [Symbol('key')]: true }, { get value() { return 1; } },
  ];
  invalid.forEach((value) => {
    expect(() => createStore({ item: [value] })).toThrow('JSON');
    const store = createStore<{ item: unknown[] }>({ item: [] });
    store.models.item([value]);
    expect(() => store.serialize()).toThrow('JSON');
  });
  expect(() => createStore([])).toThrow(TypeError);
});
