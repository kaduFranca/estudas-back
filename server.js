const express = require('express');
const cors = require('cors');
const ytdl = require('@distube/ytdl-core');
const fs = require('fs');
const path = require('path');
const OpenAI = require('openai');
const ffmpeg = require('fluent-ffmpeg');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Configurar OpenAI (token hardcoded temporariamente)
const openai = new OpenAI({ 
  apiKey: process.env.OPENAI_API_KEY || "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" 
});

// Middleware
app.use(cors());
app.use(express.json());

// Função para baixar informações do vídeo
async function downloadVideoInfo(videoUrl) {
  try {
    // Verificar se a URL é válida
    if (!ytdl.validateURL(videoUrl)) {
      throw new Error('URL do YouTube inválida');
    }

    // Tentar obter informações do vídeo com diferentes opções
    let videoInfo;
    try {
      // Primeira tentativa: método padrão
      videoInfo = await ytdl.getInfo(videoUrl);
    } catch (firstError) {
      console.log('Primeira tentativa falhou, tentando com opções alternativas...');
      
      try {
        // Segunda tentativa: com opções específicas
        videoInfo = await ytdl.getInfo(videoUrl, {
          requestOptions: {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            }
          }
        });
      } catch (secondError) {
        console.log('Segunda tentativa falhou, tentando método alternativo...');
        
        // Terceira tentativa: extrair apenas o ID e tentar novamente
        const videoId = ytdl.getVideoID(videoUrl);
        const cleanUrl = `https://www.youtube.com/watch?v=${videoId}`;
        videoInfo = await ytdl.getInfo(cleanUrl);
      }
    }
    
    return {
      title: videoInfo.videoDetails.title,
      author: videoInfo.videoDetails.author.name,
      duration: videoInfo.videoDetails.lengthSeconds,
      description: videoInfo.videoDetails.description,
      thumbnail: videoInfo.videoDetails.thumbnails[0]?.url,
      videoId: videoInfo.videoDetails.videoId
    };
  } catch (error) {
    console.error('Erro detalhado:', error);
    throw new Error(`Erro ao baixar informações do vídeo: ${error.message}`);
  }
}

// Configurações para vídeos longos
const MAX_SEGMENT_DURATION = 600; // 10 minutos em segundos (reduzido para evitar rate limiting)
const LONG_VIDEO_THRESHOLD = 1800; // 30 minutos em segundos
const RETRY_ATTEMPTS = 3; // Número de tentativas por segmento
const RETRY_DELAY = 5000; // 5 segundos entre tentativas
const SEGMENT_DELAY = 3000; // 3 segundos entre segmentos

// Função para baixar vídeo completo
async function downloadFullVideo(videoUrl) {
  const fullAudioPath = path.join(__dirname, 'temp_full_audio.mp3');
  
  try {
    console.log('Baixando vídeo completo...');
    
    const stream = ytdl(videoUrl, { filter: 'audioonly' }).pipe(fs.createWriteStream(fullAudioPath));
    
    await new Promise((resolve, reject) => {
      stream.on('finish', resolve);
      stream.on('error', reject);
    });
    
    console.log('Vídeo completo baixado com sucesso!');
    return fullAudioPath;
  } catch (error) {
    throw new Error(`Erro ao baixar vídeo completo: ${error.message}`);
  }
}

// Função para extrair segmento do áudio completo
async function extractSegment(fullAudioPath, startTime, duration, segmentIndex) {
  const segmentPath = path.join(__dirname, `temp_segment_${segmentIndex}.mp3`);
  
  return new Promise((resolve, reject) => {
    ffmpeg(fullAudioPath)
      .seekInput(startTime)
      .duration(duration)
      .output(segmentPath)
      .on('end', () => {
        console.log(`Segmento ${segmentIndex + 1} extraído com sucesso!`);
        resolve(segmentPath);
      })
      .on('error', (err) => {
        console.error(`Erro ao extrair segmento ${segmentIndex + 1}:`, err.message);
        reject(err);
      })
      .run();
  });
}

// Função para transcrever segmento individual com retry
async function transcribeSegment(fullAudioPath, startTime, duration, segmentIndex) {
  let segmentPath;
  
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
    try {
      console.log(`Processando segmento ${segmentIndex + 1} (tentativa ${attempt}/${RETRY_ATTEMPTS}): ${Math.floor(startTime/60)}:${String(startTime%60).padStart(2,'0')} - ${Math.floor((startTime+duration)/60)}:${String((startTime+duration)%60).padStart(2,'0')}`);
      
      // Extrair segmento do áudio completo
      segmentPath = await extractSegment(fullAudioPath, startTime, duration, segmentIndex);
      
      console.log(`Segmento ${segmentIndex + 1} extraído. Enviando para Whisper...`);

      // Transcrever segmento com timeout
      const transcription = await Promise.race([
        openai.audio.transcriptions.create({
          file: fs.createReadStream(segmentPath),
          model: 'whisper-1',
          response_format: 'text'
        }),
        new Promise((_, reject) => 
          setTimeout(() => reject(new Error('Timeout na transcrição')), 120000) // 2 minutos timeout
        )
      ]);

      console.log(`Segmento ${segmentIndex + 1} transcrito com sucesso!`);
      return transcription;

    } catch (error) {
      console.error(`Erro no segmento ${segmentIndex + 1} (tentativa ${attempt}):`, error.message);
      
      if (attempt === RETRY_ATTEMPTS) {
        throw error;
      }
      
      console.log(`Aguardando ${RETRY_DELAY/1000} segundos antes da próxima tentativa...`);
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
    } finally {
      // Limpar arquivo temporário do segmento
      if (segmentPath && fs.existsSync(segmentPath)) {
        fs.unlinkSync(segmentPath);
        console.log(`Arquivo temporário do segmento ${segmentIndex + 1} removido`);
      }
    }
  }
}

// Função para transcrever vídeo do YouTube (com suporte a vídeos longos)
async function transcreverYoutube(videoUrl, videoDuration) {
  try {
    console.log(`Iniciando transcrição de vídeo com ${Math.floor(videoDuration/60)} minutos...`);
    
    // Verificar se é um vídeo longo que precisa ser dividido
    if (videoDuration > LONG_VIDEO_THRESHOLD) {
      console.log('Vídeo longo detectado! Dividindo em segmentos...');
      
      const segments = [];
      const numSegments = Math.ceil(videoDuration / MAX_SEGMENT_DURATION);
      
      console.log(`Dividindo em ${numSegments} segmentos de até ${Math.floor(MAX_SEGMENT_DURATION/60)} minutos cada`);
      
      // Baixar vídeo completo uma vez
      const fullAudioPath = await downloadFullVideo(videoUrl);
      
      try {
        // Processar cada segmento
        for (let i = 0; i < numSegments; i++) {
          const startTime = i * MAX_SEGMENT_DURATION;
          const segmentDuration = Math.min(MAX_SEGMENT_DURATION, videoDuration - startTime);
          
          try {
            const segmentTranscription = await transcribeSegment(fullAudioPath, startTime, segmentDuration, i);
            segments.push(segmentTranscription);
            
            // Pausa entre segmentos para evitar rate limiting
            if (i < numSegments - 1) {
              console.log(`Aguardando ${SEGMENT_DELAY/1000} segundos antes do próximo segmento...`);
              await new Promise(resolve => setTimeout(resolve, SEGMENT_DELAY));
            }
          } catch (error) {
            console.error(`Erro ao processar segmento ${i + 1}:`, error.message);
            // Continuar com os outros segmentos mesmo se um falhar
            segments.push(`[Erro no segmento ${i + 1}: ${error.message}]`);
          }
        }
        
        // Combinar todas as transcrições
        const fullTranscription = segments.join(' ');
        console.log(`Transcrição completa finalizada! Total de ${segments.length} segmentos processados.`);
        
        return fullTranscription;
      } finally {
        // Limpar arquivo do vídeo completo
        if (fs.existsSync(fullAudioPath)) {
          fs.unlinkSync(fullAudioPath);
          console.log('Arquivo temporário do vídeo completo removido');
        }
      }
    } else {
      // Vídeo curto - processar normalmente
      console.log('Vídeo curto detectado. Processando integralmente...');
      return await transcribeShortVideo(videoUrl);
    }
    
  } catch (error) {
    console.error('Erro na transcrição:', error);
    throw new Error(`Erro na transcrição: ${error.message}`);
  }
}

// Função para transcrever vídeos curtos (método original)
async function transcribeShortVideo(videoUrl) {
  const audioPath = path.join(__dirname, 'temp_audio.mp3');
  
  try {
    console.log('Iniciando download do áudio...');
    
    // Baixar o áudio com diferentes tentativas
    let stream;
    try {
      // Primeira tentativa: formato padrão
      stream = ytdl(videoUrl, { filter: 'audioonly' }).pipe(fs.createWriteStream(audioPath));
    } catch (firstError) {
      console.log('Primeira tentativa de download falhou, tentando alternativas...');
      
      try {
        // Segunda tentativa: com qualidade específica
        stream = ytdl(videoUrl, { 
          filter: 'audioonly',
          quality: 'highestaudio'
        }).pipe(fs.createWriteStream(audioPath));
      } catch (secondError) {
        console.log('Segunda tentativa falhou, tentando com formato específico...');
        
        // Terceira tentativa: com formato específico
        stream = ytdl(videoUrl, { 
          filter: 'audioonly',
          format: 'mp4'
        }).pipe(fs.createWriteStream(audioPath));
      }
    }
    
    await new Promise((resolve, reject) => {
      stream.on('finish', resolve);
      stream.on('error', reject);
    });

    console.log('Áudio baixado com sucesso. Enviando para Whisper...');

    // Enviar para o Whisper
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioPath),
      model: 'whisper-1',
      response_format: 'text'
    });

    console.log('Transcrição concluída!');
    return transcription;

  } catch (error) {
    throw new Error(`Erro na transcrição: ${error.message}`);
  } finally {
    // Limpar arquivo temporário
    if (fs.existsSync(audioPath)) {
      fs.unlinkSync(audioPath);
      console.log('Arquivo temporário removido');
    }
  }
}

// Endpoint principal para obter transcrição
app.get('/transcription/:videoId', async (req, res) => {
  try {
    const { videoId } = req.params;
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    
    console.log(`Processando vídeo: ${videoId}`);
    
    // Baixar informações do vídeo
    const videoInfo = await downloadVideoInfo(videoUrl);
    
    // Obter transcrição
    const transcription = await transcreverYoutube(videoUrl, parseInt(videoInfo.duration));
    
    res.json({
      success: true,
      message: 'Transcrição obtida com sucesso',
      data: {
        videoInfo,
        transcription
      }
    });
    
  } catch (error) {
    console.error('Erro:', error.message);
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// Endpoint alternativo que aceita URL completa
app.post('/transcription', async (req, res) => {
  try {
    const { url } = req.body;
    
    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'URL do vídeo é obrigatória'
      });
    }
    
    console.log(`Processando URL: ${url}`);
    
    // Extrair videoId da URL
    const videoId = ytdl.getVideoID(url);
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    
    // Baixar informações do vídeo
    const videoInfo = await downloadVideoInfo(videoUrl);
    
    // Obter transcrição
    const transcription = await transcreverYoutube(videoUrl, parseInt(videoInfo.duration));
    
    res.json({
      success: true,
      message: 'Transcrição obtida com sucesso',
      data: {
        videoInfo,
        transcription
      }
    });
    
  } catch (error) {
    console.error('Erro:', error.message);
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// Endpoint de teste para verificar informações do vídeo
app.get('/test/:videoId', async (req, res) => {
  try {
    const { videoId } = req.params;
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    
    console.log(`Testando vídeo: ${videoId}`);
    
    // Apenas testar informações do vídeo (sem transcrição)
    const videoInfo = await downloadVideoInfo(videoUrl);
    
    res.json({
      success: true,
      message: 'Informações do vídeo obtidas com sucesso',
      data: {
        videoInfo,
        test: 'Apenas informações do vídeo - transcrição não testada'
      }
    });
    
  } catch (error) {
    console.error('Erro no teste:', error.message);
    res.status(400).json({
      success: false,
      message: error.message,
      suggestion: 'Tente com um vídeo diferente ou verifique se o vídeo é público'
    });
  }
});

// Endpoint de teste
app.get('/', (req, res) => {
  res.json({
    message: 'YouTube Transcription Backend',
    status: 'Funcional - Suporte a Vídeos Longos',
    endpoints: {
      'GET /transcription/:videoId': 'Obter transcrição por ID do vídeo',
      'POST /transcription': 'Obter transcrição por URL completa',
      'GET /test/:videoId': 'Testar apenas informações do vídeo (sem transcrição)',
      'GET /': 'Informações da API'
    },
    features: {
      'Vídeos Curtos': 'Até 30 minutos - processamento direto',
      'Vídeos Longos': 'Mais de 30 minutos - divisão automática em segmentos de 15min',
      'Processamento': 'Sequencial com combinação automática das transcrições'
    },
    note: 'Configure sua OPENAI_API_KEY no arquivo .env ou no código',
    troubleshooting: 'Se houver erro "Could not extract functions", use /test/:videoId primeiro'
  });
});

// Iniciar servidor
app.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
  console.log(`Acesse: http://localhost:${PORT}`);
});
