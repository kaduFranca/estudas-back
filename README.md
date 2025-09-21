# YouTube Transcription Backend

Backend em Node.js para extrair transcrições de vídeos do YouTube.

## Funcionalidades

- ✅ Download de informações de vídeos do YouTube
- ✅ Extração de transcrições usando OpenAI Whisper
- ✅ Limpeza automática de arquivos temporários

## Instalação

1. Clone o repositório
2. Instale as dependências:
```bash
npm install
```

3. Configure sua API Key do OpenAI:
   - Crie um arquivo `.env` na raiz do projeto
   - Adicione: `OPENAI_API_KEY=sua_api_key_aqui`
   - Ou edite diretamente no código em `server.js` (linha 14)

4. Execute o servidor:
```bash
npm start
```

Para desenvolvimento com auto-reload:
```bash
npm run dev
```

## Uso da API

### Endpoints Disponíveis

#### 1. Obter transcrição por ID do vídeo
```
GET /transcription/:videoId
```

Exemplo:
```
GET /transcription/dQw4w9WgXcQ
```

#### 2. Obter transcrição por URL completa
```
POST /transcription
Content-Type: application/json

{
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
}
```

#### 3. Informações da API
```
GET /
```

## Exemplo de Resposta

```json
{
  "success": true,
  "message": "Transcrição obtida com sucesso",
  "data": {
    "videoInfo": {
      "title": "Título do Vídeo",
      "author": "Nome do Canal",
      "duration": "180",
      "description": "Descrição do vídeo...",
      "thumbnail": "https://...",
      "videoId": "dQw4w9WgXcQ"
    },
    "transcription": "Esta é a transcrição completa do vídeo obtida através do OpenAI Whisper..."
  }
}
```

## Tecnologias Utilizadas

- Node.js
- Express.js
- ytdl-core
- OpenAI Whisper API
- CORS

## Como Funciona

### Vídeos Curtos (até 30 minutos)
1. **Download do Áudio**: O vídeo do YouTube é baixado apenas como áudio usando `@distube/ytdl-core`
2. **Transcrição**: O áudio é enviado para o OpenAI Whisper para transcrição
3. **Limpeza**: O arquivo temporário de áudio é automaticamente removido
4. **Resposta**: Retorna as informações do vídeo + transcrição completa

### Vídeos Longos (mais de 30 minutos)
1. **Detecção**: Sistema detecta vídeos longos automaticamente
2. **Segmentação**: Divide o vídeo em segmentos de 15 minutos
3. **Processamento Sequencial**: Cada segmento é baixado e transcrito separadamente
4. **Combinação**: Todas as transcrições são combinadas em uma única resposta
5. **Progresso**: Logs detalhados mostram o progresso de cada segmento
6. **Tolerância a Falhas**: Se um segmento falhar, continua com os outros

## Limites e Configurações

- **Vídeos Curtos**: Até 30 minutos (1.800 segundos)
- **Segmentos**: 15 minutos (900 segundos) cada
- **Pausa entre Segmentos**: 2 segundos (evita rate limiting)
- **Tolerância a Falhas**: Continua mesmo se alguns segmentos falharem

## Exemplos de Uso

### Vídeo de 2 horas
```bash
# Será dividido em 8 segmentos de 15 minutos
curl http://localhost:3000/transcription/VIDEO_ID_2_HORAS
```

### Vídeo de 10 minutos  
```bash
# Processado integralmente
curl http://localhost:3000/transcription/VIDEO_ID_10_MIN
```

## Próximos Passos

- [x] Suporte a vídeos longos com segmentação
- [ ] Adicionar cache de transcrições
- [ ] Implementar rate limiting
- [ ] Adicionar testes automatizados
- [ ] Suporte a diferentes formatos de saída (JSON, SRT, etc.)
- [ ] Interface de progresso em tempo real
