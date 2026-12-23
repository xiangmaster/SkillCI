import { createServer } from 'node:http'
import { cases } from './tasks.ts'
export function fixture(
  state: () => { extra: boolean; hang?: AbortController; miss?: boolean },
) {
  return createServer(async (req, res) => {
    try {
      let raw = ''
      for await (const data of req) raw += data
      const { messages, tools } = JSON.parse(raw)
      if (JSON.parse(raw).response_format?.type === 'json_object') {
        const data = JSON.parse(messages[1].content)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    pass: data.response === 'first error: unit-test',
                    reason: '核对失败步骤',
                  }),
                },
              },
            ],
            usage: { total_tokens: 23 },
          }),
        )
        return
      }
      const text = raw.includes('/result.txt')
      const root = JSON.stringify(messages).match(
        /(\/[^ "\\\n]*skillci-live-[^/]+\/repo)/,
      )?.[1]
      const step = messages.filter((x: any) => x.role === 'tool').length
      const id = tools?.find((x: any) => x.function.name === 'skill')?.function
        .parameters.properties.id
        ? 'id'
        : 'name'
      const { extra, hang, miss } = state()
      if (hang) {
        hang.abort()
        return
      }
      const task = cases.find((t) => raw.includes('/' + t.file)) ?? cases[0]
      const read = ['read', { filePath: root + '/' + task.file }]
      const calls = [
        ...(task.expected && !miss ? [['skill', { [id]: task.expected }]] : []),
        read,
        ...(extra ? [read] : []),
        [
          'write',
          {
            filePath: root + (text ? '/result.txt' : '/result.json'),
            content: text
              ? 'first error: unit-test'
              : JSON.stringify(task.answer),
          },
        ],
      ]
      const call = root && tools?.length ? calls[step] : null
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'call_' + step,
                type: 'function',
                function: { name: call[0], arguments: JSON.stringify(call[1]) },
              },
            ],
          }
        : { content: 'done' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [d, f] of [
        [{ role: 'assistant' }, null],
        [delta, null],
        [{}, call ? 'tool_calls' : 'stop'],
      ])
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'chatcmpl-1',
              model: 'fixture',
              object: 'chat.completion.chunk',
              created: 1,
              choices: [{ index: 0, delta: d, finish_reason: f }],
            }) +
            '\n\n',
        )
      res.end('data: [DONE]\n\n')
    } catch {
      res.writeHead(400).end()
    }
  })
}
