# Use Python 3.12 slim base image for a smaller footprint
FROM python:3.12-slim

# Install uv package manager as an alternative to pip
RUN pip install uv

# Set the working directory in the container
WORKDIR /app

# Copy dependency files first to leverage Docker cache
COPY pyproject.toml uv.lock ./

# Install dependencies using uv in frozen mode (exact versions)
RUN uv sync --frozen

# Copy the rest of the application code
COPY . .

# Expose port 3000 for the FastAPI server
EXPOSE 3000

# Start the FastAPI server using uvicorn through uv
CMD ["uv", "run", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "3000"]
