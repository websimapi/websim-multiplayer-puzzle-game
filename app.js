const { useState, useEffect, useRef, useMemo } = React;
const { createRoot } = ReactDOM;

// Constants for puzzle configuration
const DIFFICULTY_LEVELS = {
  EASY: { rows: 3, cols: 3 },
  MEDIUM: { rows: 4, cols: 4 },
  HARD: { rows: 5, cols: 5 }
};

const PUZZLE_WIDTH = 600;
const PUZZLE_HEIGHT = 400;

// Main App Component
function App() {
  const room = useRef(new WebsimSocket()).current;
  const [initialized, setInitialized] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [puzzleActive, setPuzzleActive] = useState(false);
  const [completedPuzzles, setCompletedPuzzles] = useState([]);
  const [gameState, setGameState] = useState(null);
  const [playerScores, setPlayerScores] = useState({});
  const [currentUser, setCurrentUser] = useState(null);
  const [canGenerate, setCanGenerate] = useState(false);

  // Use React's useSyncExternalStore to get real-time updates
  const completedPuzzleRecords = useMemo(() => room.collection('completed_puzzle').getList(), [room]);
  const contributorRecords = useMemo(() => room.collection('puzzle_contributor').getList(), [room]);

  // Initialize the room and subscribe to state changes
  useEffect(() => {
    const init = async () => {
      await room.initialize();

      // Get current user
      const peers = Object.values(room.peers);
      const currentUser = peers.find(peer => peer.id === room.clientId);
      setCurrentUser(currentUser);

      room.subscribeRoomState((state) => {
        setGameState(state);
        
        // Check if there's an active puzzle
        if (state?.currentPuzzle) {
          setPuzzleActive(true);
        } else {
          setPuzzleActive(false);
          setCanGenerate(true);
        }
      });

      room.subscribePresence((presence) => {
        // Track player scores and pieces placed
        const scores = {};
        Object.entries(presence).forEach(([clientId, data]) => {
          if (data?.piecesPlaced) {
            scores[clientId] = data.piecesPlaced;
          }
        });
        setPlayerScores(scores);
      });

      // Load completed puzzles from database
      setCompletedPuzzles(completedPuzzleRecords);
      
      setInitialized(true);
    };

    init();
  }, []);

  // Generate puzzle image using AI
  const handleGeneratePuzzle = async () => {
    if (!prompt.trim() || !canGenerate) return;
    
    setLoading(true);
    try {
      // Generate image using the LLM with better error handling
      const result = await websim.imageGen({
        prompt: prompt,
        aspect_ratio: "3:2",
        width: 1200,  // Specify explicit dimensions
        height: 800
      });
      
      if (!result || !result.url) {
        throw new Error("Failed to generate image - no URL returned");
      }
      
      // Create puzzle pieces from the image
      const difficultyLevel = DIFFICULTY_LEVELS.MEDIUM;
      const pieces = generatePuzzlePieces(result.url, difficultyLevel);
      
      // Shuffle pieces and update room state with the new puzzle
      const shuffledPieces = shufflePieces(pieces);
      
      // Update room state with new puzzle
      room.updateRoomState({
        currentPuzzle: {
          id: Date.now().toString(),
          imageUrl: result.url,
          prompt: prompt,
          pieces: shuffledPieces,
          difficulty: difficultyLevel,
          startTime: new Date().toISOString(),
          createdBy: currentUser.username,
          completedPieces: {}
        }
      });
      
      // Reset player piece counter
      room.updatePresence({
        piecesPlaced: 0
      });
      
      setCanGenerate(false);
    } catch (error) {
      console.error("Failed to generate puzzle:", error);
      alert("Failed to generate puzzle. Please try again with a different description.");
      setCanGenerate(true);
    } finally {
      setLoading(false);
      setPrompt('');
    }
  };

  // Generate puzzle pieces
  const generatePuzzlePieces = (imageUrl, difficulty) => {
    const { rows, cols } = difficulty;
    const pieceWidth = PUZZLE_WIDTH / cols;
    const pieceHeight = PUZZLE_HEIGHT / rows;
    
    const pieces = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        pieces.push({
          id: `piece-${row}-${col}`,
          row,
          col,
          width: pieceWidth,
          height: pieceHeight,
          correctX: col * pieceWidth,
          correctY: row * pieceHeight,
          currentX: 0, // Will be shuffled
          currentY: 0, // Will be shuffled
          placed: false,
          clipPath: `inset(${row * pieceHeight}px ${PUZZLE_WIDTH - (col + 1) * pieceWidth}px ${PUZZLE_HEIGHT - (row + 1) * pieceHeight}px ${col * pieceWidth}px)`
        });
      }
    }
    
    return pieces;
  };

  // Shuffle pieces around the puzzle frame
  const shufflePieces = (pieces) => {
    const shuffled = [...pieces];
    
    // Randomly place pieces around the frame
    for (let i = 0; i < shuffled.length; i++) {
      const angle = Math.random() * Math.PI * 2;
      const distance = 100 + Math.random() * 200;
      
      shuffled[i] = {
        ...shuffled[i],
        currentX: Math.cos(angle) * distance + PUZZLE_WIDTH / 2 - shuffled[i].width / 2,
        currentY: Math.sin(angle) * distance + PUZZLE_HEIGHT / 2 - shuffled[i].height / 2,
        placed: false
      };
    }
    
    return shuffled;
  };

  // Handle piece placement
  const handlePiecePlacement = (pieceId, x, y) => {
    if (!gameState?.currentPuzzle) return;
    
    const currentPuzzle = { ...gameState.currentPuzzle };
    const pieces = [...currentPuzzle.pieces];
    
    const pieceIndex = pieces.findIndex(p => p.id === pieceId);
    if (pieceIndex === -1) return;
    
    const piece = pieces[pieceIndex];
    const tolerance = 20; // Snap distance in pixels
    
    // Check if piece is close to correct position
    const isClose = 
      Math.abs(x - piece.correctX) < tolerance && 
      Math.abs(y - piece.correctY) < tolerance;
    
    if (isClose) {
      // Piece is placed correctly
      pieces[pieceIndex] = {
        ...piece,
        currentX: piece.correctX,
        currentY: piece.correctY,
        placed: true
      };
      
      // Update player score
      const currentScore = playerScores[room.clientId] || 0;
      room.updatePresence({
        piecesPlaced: currentScore + 1
      });
      
      // Record who placed this piece
      const completedPieces = { ...currentPuzzle.completedPieces };
      completedPieces[pieceId] = {
        placedBy: currentUser.username,
        placedAt: new Date().toISOString()
      };
      
      // Update puzzle state
      room.updateRoomState({
        currentPuzzle: {
          ...currentPuzzle,
          pieces,
          completedPieces
        }
      });
      
      // Check if puzzle is complete
      if (pieces.every(p => p.placed)) {
        handlePuzzleComplete();
      }
    } else {
      // Just update piece position
      pieces[pieceIndex] = {
        ...piece,
        currentX: x,
        currentY: y
      };
      
      room.updateRoomState({
        currentPuzzle: {
          ...currentPuzzle,
          pieces
        }
      });
    }
  };

  // Handle puzzle completion
  const handlePuzzleComplete = async () => {
    if (!gameState?.currentPuzzle) return;
    
    const puzzle = gameState.currentPuzzle;
    const endTime = new Date().toISOString();
    const startTime = new Date(puzzle.startTime);
    const completionTimeMs = new Date(endTime) - startTime;
    
    // Save to database
    await room.collection('completed_puzzle').create({
      puzzleId: puzzle.id,
      imageUrl: puzzle.imageUrl,
      prompt: puzzle.prompt,
      startTime: puzzle.startTime,
      endTime,
      completionTimeMs,
      difficulty: puzzle.difficulty,
      createdBy: puzzle.createdBy
    });
    
    // Save contributors
    Object.entries(puzzle.completedPieces).forEach(async ([pieceId, data]) => {
      await room.collection('puzzle_contributor').create({
        puzzleId: puzzle.id,
        pieceId,
        placedBy: data.placedBy,
        placedAt: data.placedAt
      });
    });
    
    // Reset room state for next puzzle
    room.updateRoomState({
      currentPuzzle: null
    });
    
    // Allow new puzzle generation
    setCanGenerate(true);
  };

  // Loading state
  if (!initialized) {
    return <div className="loading">Loading game...</div>;
  }

  return (
    <div className="app-container">
      <header className="header">
        <h1>Multiplayer Puzzle Game</h1>
      </header>
      
      <div className="game-container">
        {/* Puzzle generation controls */}
        <div className="puzzle-generation">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Enter a description for the puzzle image..."
            className="prompt-input"
            disabled={loading || !canGenerate || puzzleActive}
          />
          <button
            onClick={handleGeneratePuzzle}
            className="action-button"
            disabled={loading || !canGenerate || puzzleActive || !prompt.trim()}
          >
            {loading ? "Generating..." : "Generate Puzzle"}
          </button>
        </div>
        
        {/* Current puzzle info */}
        {gameState?.currentPuzzle && (
          <div className="current-puzzle-info">
            <h3>Current Puzzle: "{gameState.currentPuzzle.prompt}"</h3>
            <p>Created by: {gameState.currentPuzzle.createdBy}</p>
            <PuzzleTimer startTime={gameState.currentPuzzle.startTime} isActive={true} />
          </div>
        )}
        
        {/* Puzzle area */}
        {gameState?.currentPuzzle ? (
          <PuzzleBoard 
            puzzle={gameState.currentPuzzle} 
            onPiecePlacement={handlePiecePlacement}
          />
        ) : (
          <div className="puzzle-area">
            <h2>{canGenerate ? "Generate a new puzzle!" : "Waiting for puzzle..."}</h2>
          </div>
        )}
        
        {/* Players list */}
        <div className="lobby-info">
          <h2>Players in Lobby</h2>
          <PlayersDisplay peers={room.peers} scores={playerScores} />
        </div>
        
        {/* Leaderboard */}
        <Leaderboard completedPuzzles={completedPuzzleRecords} contributors={contributorRecords} />
      </div>
    </div>
  );
}

// Puzzle board component 
function PuzzleBoard({ puzzle, onPiecePlacement }) {
  const dragRef = useRef(null);
  const [draggingPiece, setDraggingPiece] = useState(null);
  
  // Handle mouse down on a piece
  const handleMouseDown = (e, piece) => {
    if (piece.placed) return;
    
    const rect = e.target.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;
    
    setDraggingPiece({
      ...piece,
      offsetX,
      offsetY
    });
    
    e.target.classList.add('dragging');
  };
  
  // Handle mouse move
  const handleMouseMove = (e) => {
    if (!draggingPiece) return;
    
    const puzzleArea = e.currentTarget.getBoundingClientRect();
    const newX = e.clientX - puzzleArea.left - draggingPiece.offsetX;
    const newY = e.clientY - puzzleArea.top - draggingPiece.offsetY;
    
    // Update visually during drag
    if (dragRef.current) {
      dragRef.current.style.left = `${newX}px`;
      dragRef.current.style.top = `${newY}px`;
    }
  };
  
  // Handle mouse up
  const handleMouseUp = (e) => {
    if (!draggingPiece) return;
    
    const puzzleArea = e.currentTarget.getBoundingClientRect();
    const newX = e.clientX - puzzleArea.left - draggingPiece.offsetX;
    const newY = e.clientY - puzzleArea.top - draggingPiece.offsetY;
    
    // Notify parent component
    onPiecePlacement(draggingPiece.id, newX, newY);
    
    // Reset dragging state
    if (dragRef.current) {
      dragRef.current.classList.remove('dragging');
    }
    setDraggingPiece(null);
  };
  
  return (
    <div 
      className="puzzle-area"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      {/* Puzzle frame */}
      <div 
        className="puzzle-frame"
        style={{
          width: `${PUZZLE_WIDTH}px`,
          height: `${PUZZLE_HEIGHT}px`
        }}
      />
      
      {/* Puzzle pieces */}
      {puzzle.pieces.map(piece => (
        <div
          key={piece.id}
          ref={draggingPiece?.id === piece.id ? dragRef : null}
          className={`puzzle-piece ${piece.placed ? 'placed' : ''}`}
          style={{
            width: `${piece.width}px`,
            height: `${piece.height}px`,
            left: `${piece.currentX}px`,
            top: `${piece.currentY}px`,
            backgroundImage: `url(${puzzle.imageUrl})`,
            backgroundSize: `${PUZZLE_WIDTH}px ${PUZZLE_HEIGHT}px`,
            backgroundPosition: `-${piece.correctX}px -${piece.correctY}px`
          }}
          onMouseDown={(e) => !piece.placed && handleMouseDown(e, piece)}
        />
      ))}
    </div>
  );
}

// Timer component
function PuzzleTimer({ startTime, isActive }) {
  const [elapsed, setElapsed] = useState(0);
  
  useEffect(() => {
    if (!isActive) return;
    
    const start = new Date(startTime).getTime();
    
    const interval = setInterval(() => {
      const now = new Date().getTime();
      setElapsed(now - start);
    }, 1000);
    
    return () => clearInterval(interval);
  }, [startTime, isActive]);
  
  // Format time
  const formatTime = (ms) => {
    const seconds = Math.floor((ms / 1000) % 60);
    const minutes = Math.floor((ms / (1000 * 60)) % 60);
    
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  };
  
  return (
    <div className="timer">
      Time: {formatTime(elapsed)}
    </div>
  );
}

// Players display component
function PlayersDisplay({ peers, scores }) {
  return (
    <div className="players-container">
      {Object.values(peers).map(peer => (
        <div key={peer.id} className="player-item">
          <img 
            src={peer.avatarUrl || `https://images.websim.ai/avatar/${peer.username}`} 
            alt={peer.username}
            className="player-avatar"
          />
          <div>
            <div>{peer.username}</div>
            <div>Pieces placed: {scores[peer.id] || 0}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

// Leaderboard component
function Leaderboard({ completedPuzzles, contributors }) {
  const sortedPuzzles = useMemo(() => {
    return [...completedPuzzles].sort((a, b) => a.completionTimeMs - b.completionTimeMs);
  }, [completedPuzzles]);
  
  // Group contributors by puzzle
  const puzzleContributors = useMemo(() => {
    const result = {};
    contributors.forEach(contribution => {
      if (!result[contribution.puzzleId]) {
        result[contribution.puzzleId] = [];
      }
      result[contribution.puzzleId].push(contribution);
    });
    return result;
  }, [contributors]);
  
  // Get top contributors for a puzzle
  const getTopContributor = (puzzleId) => {
    const puzzleContribs = puzzleContributors[puzzleId] || [];
    
    // Count pieces by user
    const counts = {};
    puzzleContribs.forEach(contrib => {
      counts[contrib.placedBy] = (counts[contrib.placedBy] || 0) + 1;
    });
    
    // Find max contributor
    let maxCount = 0;
    let topContributor = '';
    
    Object.entries(counts).forEach(([username, count]) => {
      if (count > maxCount) {
        maxCount = count;
        topContributor = username;
      }
    });
    
    return { username: topContributor, count: maxCount };
  };
  
  if (sortedPuzzles.length === 0) {
    return (
      <div className="leaderboard">
        <h2>Leaderboard</h2>
        <p className="loading">No completed puzzles yet</p>
      </div>
    );
  }
  
  return (
    <div className="leaderboard">
      <h2>Completed Puzzles</h2>
      <table className="leaderboard-table">
        <thead>
          <tr>
            <th>Puzzle</th>
            <th>Completion Time</th>
            <th>Created By</th>
            <th>Top Contributor</th>
          </tr>
        </thead>
        <tbody>
          {sortedPuzzles.map(puzzle => {
            const topContributor = getTopContributor(puzzle.puzzleId);
            const completionTime = formatTimeFromMs(puzzle.completionTimeMs);
            
            return (
              <tr key={puzzle.id}>
                <td>{puzzle.prompt}</td>
                <td>{completionTime}</td>
                <td>{puzzle.createdBy}</td>
                <td>{topContributor.username} ({topContributor.count} pieces)</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Helper to format time from milliseconds
function formatTimeFromMs(ms) {
  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

// Render the app
const root = createRoot(document.getElementById('root'));
root.render(<App />);