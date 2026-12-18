// La riga del cervello sopra il prompt: quante note e quanto testo sono arrivati, e il pulsante che apre il sito.
import type { EngineInterface } from 'claude-code'

type AbovePromptEvent = Parameters<EngineInterface['ui']['resolve']>[0]

/** Quello che la riga mostra. `isOpening` vale mentre il sito si sta aprendo: il pulsante lo dice nella scritta. */
export interface BandInfo {
  notes: number
  injectedChars: number
  isOpening: boolean
}

export function brainBand($: EngineInterface, e: AbovePromptEvent, info: BandInfo, open: () => void) {
  const { Box, Button, Text } = $.ui.resolve(e)
  return (
    <Box>
      <Text dimColor>
        Cervello · {info.notes} note · {info.injectedChars} caratteri iniettati{' '}
      </Text>
      <Button key="apri-sito" label={info.isOpening ? 'Apertura…' : 'Apri il sito'} onPress={open} />
    </Box>
  )
}
